// ===== 設定 =====
const TRAIN_POLL_MS = 15 * 1000;        // 列車位置: 15秒間隔
const INFO_POLL_MS = 90 * 1000;         // 運行情報: 90秒間隔
const DELAY_THRESHOLD_SEC = 60;         // 1分以上の遅れからバッジ表示
const STACK_VISIBLE_MAX = 2;            // 縦スタックで無条件表示する本数
// 画面に表示される版数。sw.js の CACHE_NAME の版数と揃える（古いキャッシュが残っていないかの確認用）
const APP_VERSION = "joban v11";

// 確認用パネル(URL末尾に ?debug=1 を付けると表示)に出す状態
const dbg = {
  train: { raw: null, shown: null, dropped: [], err: "" },
  info: { raw: null, matched: null, normal: null, abnormal: null, jobanLike: [], err: "" },
};
const DEFAULT_API_BASE = "https://api-challenge.odpt.org/api/v4";

// APIのベースURL。JR東日本の列車ロケーション情報は「公共交通オープンデータチャレンジ2026限定」
// （チャレンジ限定ライセンス）で、チャレンジ用エンドポイント(api-challenge.odpt.org)から
// チャレンジ用アクセストークンで取得する。設定画面から変更できる(未設定なら DEFAULT_API_BASE)。
function getApiBase() {
  return (localStorage.getItem("odpt_api_base_joban") || DEFAULT_API_BASE).replace(/\/+$/, "");
}

const stationIndexById = new Map(STATIONS.map((s, i) => [s.id, i]));
// ODPTの駅IDは大文字小文字の揺れがあり得るため、小文字化して正規のIDに引き直す
const stationCanonicalByLower = new Map(STATIONS.map((s) => [s.id.toLowerCase(), s.id]));
function canonicalStationId(shortId) {
  return shortId ? stationCanonicalByLower.get(shortId.toLowerCase()) || null : null;
}
const otherStationNameByLower = new Map(
  Object.entries(OTHER_STATION_SHORT_NAMES).map(([k, v]) => [k.toLowerCase(), v])
);

function getApiKey() {
  return localStorage.getItem("odpt_api_key_joban") || "";
}

// ===== ODPT フルID変換ヘルパー =====
function stationShortIdFromFull(fullId) {
  if (!fullId) return null;
  const parts = fullId.split(".");
  return parts[parts.length - 1] || null;
}

// ===== データ取得 =====

async function fetchTrains() {
  const key = getApiKey();
  if (!key) {
    return generateSampleTrains();
  }
  const url = `${getApiBase()}/odpt:Train?odpt:railway=${LINE_RAILWAY}&acl:consumerKey=${encodeURIComponent(key)}`;
  let res;
  try {
    res = await fetch(url);
  } catch (networkErr) {
    // fetch自体が失敗する場合、多くはCORSまたはネットワーク不通
    throw new Error(
      "APIへの接続に失敗しました(CORS制限、通信不可、またはURL誤りの可能性)。" +
      "ブラウザのDevTools(コンソール/ネットワークタブ)を確認してください。"
    );
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(`Train API error: HTTP ${res.status} ${bodyText.slice(0, 200)}`);
  }
  const raw = await res.json();
  console.log(`[odpt:Train] 取得件数: ${raw.length}件`, raw.length ? raw[0] : null);
  const results = raw.map((t) => ({ t, n: normalizeTrain(t) }));
  const normalized = results.filter((r) => r.n).map((r) => r.n);
  const tail = (id) => (id ? String(id).split(/[.:]/).pop() : "なし");
  dbg.train.raw = raw.length;
  dbg.train.shown = normalized.length;
  // 画面に出ない列車(駅が路線の駅リストに無い・方向が未登録など)の内訳を、確認用パネルに出す
  dbg.train.dropped = results
    .filter((r) => !r.n)
    .slice(0, 5)
    .map((r) =>
      `${r.t["odpt:trainNumber"] || "?"} 駅=${tail(r.t["odpt:fromStation"])} ` +
      `方向=${tail(r.t["odpt:railDirection"])} 行先=${tail((r.t["odpt:destinationStation"] || [])[0])}`
    );
  if (raw.length > 0 && normalized.length === 0) {
    console.warn(
      "[odpt:Train] APIからデータは取得できましたが、全件フィルタで除外されました。" +
      "raw[0]の odpt:railDirection / odpt:fromStation の値が stations.js の定義と" +
      "一致しているか確認してください。", raw[0]
    );
  }
  return normalized;
}

async function fetchTrainInformation() {
  const key = getApiKey();
  if (!key) {
    return generateSampleInformation();
  }
  const url = `${getApiBase()}/odpt:TrainInformation?odpt:operator=${LINE_INFO_OPERATOR}&acl:consumerKey=${encodeURIComponent(key)}`;
  let res;
  try {
    res = await fetch(url);
  } catch (networkErr) {
    throw new Error("運行情報APIへの接続に失敗しました(CORS制限または通信不可の可能性)。");
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(`TrainInformation API error: HTTP ${res.status} ${bodyText.slice(0, 200)}`);
  }
  const raw = await res.json();
  const railways = [...new Set(raw.map((it) => it["odpt:railway"] || "(railwayなし)"))];
  // 88件など多い場合に全部を展開しなくて済むよう、常磐線に関係しそうな路線IDだけを文字列で出す
  const jobanLike = railways.filter((r) => /joban/i.test(r));
  console.log(`[odpt:TrainInformation] 取得件数: ${raw.length}件 / 常磐関連のrailway: ${JSON.stringify(jobanLike)}`);

  // railway が無い情報は「全線向けのお知らせ」とみなして残す
  const matched = raw.filter(
    (it) => !it["odpt:railway"] || (it["odpt:railway"] || "").includes(LINE_RAILWAY_KEY)
  );
  const infoList = matched.map(normalizeInformation).filter(Boolean);
  dbg.info = {
    raw: raw.length,
    matched: matched.length,
    normal: infoList.filter((i) => i.isNormal).length,
    abnormal: infoList.filter((i) => !i.isNormal).length,
    jobanLike,
    items: infoList.map(
      (i) => `[${i.isNormal ? "平常" : "異常"}判定] 状態="${i.status || "(なし)"}" 本文="${i.text.slice(0, 70)}"`
    ),
    err: "",
  };
  console.log(`[運行情報] この路線に該当: ${matched.length}件`, JSON.stringify(matched.slice(0, 2)));

  if (raw.length === 0) {
    setInfoStatus("運行情報: データなし(取得0件)", true);
  } else if (matched.length === 0) {
    console.warn(
      `[運行情報] 取得した${raw.length}件のうち、"${LINE_RAILWAY_KEY}" を含む路線の情報がありませんでした。` +
      `上の「常磐関連のrailway」を確認し、app.js の絞り込み条件を合わせてください。`
    );
    setInfoStatus(`運行情報: この路線の情報なし(取得${raw.length}件)`, true);
  } else if (infoList.length === 0) {
    setInfoStatus(`運行情報: 本文が取得できません(該当${matched.length}件)`, true);
  } else if (infoList.every((i) => i.isNormal)) {
    setInfoStatus("", false);   // 平常運転のときも、画面上部の帯に運行情報が出る
  } else {
    setInfoStatus("", false);   // 異常があるときは、画面上部の赤い帯に出る
  }
  return infoList;
}

const warnedDirections = new Set();

function normalizeTrain(t) {
  const fromFull = t["odpt:fromStation"];
  const fromShort = canonicalStationId(stationShortIdFromFull(fromFull));
  if (!fromShort) {
    // 境界駅など、この路線の駅として解決できない場合は表示対象外
    return null;
  }
  const direction = t["odpt:railDirection"];
  const lane = DIRECTION_LANE[direction] || null;
  if (!lane) {
    if (!warnedDirections.has(direction)) {
      warnedDirections.add(direction);
      console.warn(
        `[railDirection未対応] "${direction}" は stations.js の DIRECTION_LANE に未登録のため、` +
        `この方向の列車は表示されません。列車番号=${t["odpt:trainNumber"]}`
      );
    }
    return null;
  }

  const typeId = t["odpt:trainType"];
  const typeStyle = TRAIN_TYPE_STYLE[typeId] || null;

  if (typeId && !typeStyle) {
    console.warn(
      `[trainType未対応] "${typeId}" はTRAIN_TYPE_STYLEに未登録のためグレーのアイコンのみで表示しています。` +
      `列車番号=${t["odpt:trainNumber"]}, 行き先=${JSON.stringify(t["odpt:destinationStation"] || t["odpt:terminalStation"])}, ` +
      `方向=${direction}。正しい種別名が分かれば stations.js に追加してください。`
    );
  }

  const typeLabel = typeStyle
    ? (typeStyle.labelByLane ? typeStyle.labelByLane[lane] : typeStyle.label)
    : null;

  // 行き先: ODPT v4 は destinationStation(配列)、旧東京メトロAPI系は terminalStation の場合があるため両対応
  const destRaw = t["odpt:destinationStation"] || t["odpt:terminalStation"] || [];
  const destArr = Array.isArray(destRaw) ? destRaw : [destRaw];
  const destFull = destArr.length ? destArr[0] : null;
  const destShort = destFull ? stationShortIdFromFull(destFull) : null;
  // 自社線の駅は「フルIDが自社線の接頭辞で始まる」場合だけ STATIONS から解決する
  // (他社の同名ID末尾と取り違えないため)
  const isOwnStation = !!destFull && destFull.startsWith(`odpt.Station:${LINE_STATION_PREFIX}.`);
  const destOwnId = isOwnStation ? canonicalStationId(destShort) : null;
  const destStation = destOwnId ? STATIONS.find((s) => s.id === destOwnId) : null;
  // 直通先は、フルID完全一致 → 駅ID末尾(短縮ID)一致 の順で OTHER_* テーブルから解決。
  // どちらでも解決できない場合のみ行き先欄を非表示にする。
  const destName = destStation
    ? destStation.name
    : (destFull && (OTHER_OPERATOR_STATION_NAMES[destFull] || (destShort && otherStationNameByLower.get(destShort.toLowerCase())))) || null;

  if (destFull && !destName) {
    console.warn(
      `[destination未解決] "${destFull}" は対応表に未登録のため行き先欄を非表示にしています。` +
      `表示したい場合は stations.js の OTHER_STATION_SHORT_NAMES に「${destShort}」を追加してください。`
    );
  }

  const delaySec = typeof t["odpt:delay"] === "number" ? t["odpt:delay"] : 0;

  // 駅間走行中(odpt:toStation あり)なら、出発駅から次駅へ向かう方向を求める。
  // +1 = 右隣の駅へ(北行), -1 = 左隣の駅へ(南行), 0 = 停車中/判定不能
  const toShort = canonicalStationId(stationShortIdFromFull(t["odpt:toStation"]));
  const fromIdx = stationIndexById.get(fromShort);
  const toIdx = toShort ? stationIndexById.get(toShort) : undefined;
  const betweenDir =
    toIdx !== undefined && Math.abs(toIdx - fromIdx) === 1 ? Math.sign(toIdx - fromIdx) : 0;

  return {
    id: t["owl:sameAs"] || `${t["odpt:trainNumber"]}-${fromShort}`,
    trainNumber: t["odpt:trainNumber"] || "",
    typeId,
    typeLabel,
    typeBg: typeStyle ? typeStyle.bg : null,
    typeFg: typeStyle ? typeStyle.fg : null,
    destName,
    stationId: fromShort,
    lane,
    delaySec,
    betweenDir,
  };
}

function normalizeInformation(info) {
  const text = info["odpt:trainInformationText"];
  const status = info["odpt:trainInformationStatus"];
  const ja = (obj) => (obj && typeof obj === "object" ? obj.ja : obj) || "";
  const statusJa = ja(status);
  const textJa = ja(text);
  if (!textJa) return null;
  // status があればそれで判定。無い場合は本文で判定する。
  // 「見込みはありません」など運転見合わせの文に含まれる表現で誤って平常と判定しないよう、
  // 平常と判断する言い回しは限定し、迷う場合は異常扱い(=バナーを出す)にする。
  const isNormal = statusJa
    ? statusJa.includes("平常")
    : /平常|情報はありません|遅れはありません|影響はありません/.test(textJa);
  return { text: textJa, status: statusJa, isNormal };
}

// ===== サンプルデータ（APIキー未設定時のデモ用） =====

function generateSampleTrains() {
  return [
    { id: "s1", trainNumber: "1204K", typeId: "odpt.TrainType:JR-East.Local", typeLabel: "各駅停車", typeBg: "#000", typeFg: "#fff", destName: "取手", stationId: "Matsudo", lane: "up", delaySec: 0, betweenDir: 1 },
    { id: "s2", trainNumber: "1305S", typeId: "odpt.TrainType:Odakyu.CommuterSemiExpress", typeLabel: "通勤準急", typeBg: "#66BB6A", typeFg: "#fff", destName: "我孫子", stationId: "Kashiwa", lane: "up", delaySec: 120 },
    { id: "s3", trainNumber: "1411K", typeId: "odpt.TrainType:JR-East.Local", typeLabel: "各駅停車", typeBg: "#000", typeFg: "#fff", destName: "代々木上原", stationId: "Kanamachi", lane: "down", delaySec: 0 },
    { id: "s4", trainNumber: "9001", typeId: "odpt.TrainType:Unknown", typeLabel: null, typeBg: null, typeFg: null, destName: null, stationId: "Abiko", lane: "up", delaySec: 0 },
    { id: "s5", trainNumber: "1507S", typeId: "odpt.TrainType:JR-East.Local", typeLabel: "各駅停車", typeBg: "#000", typeFg: "#fff", destName: "唐木田", stationId: "KitaKashiwa", lane: "down", delaySec: 90, betweenDir: -1 },
    { id: "s6", trainNumber: "1609K", typeId: "odpt.TrainType:JR-East.Local", typeLabel: "各駅停車", typeBg: "#000", typeFg: "#fff", destName: "代々木上原", stationId: "Ayase", lane: "down", delaySec: 0 },
  ];
}

function generateSampleInformation() {
  return [{ text: "人身事故の影響で北千住方面に遅れが出ています", isNormal: false }];
}

// ===== 描画 =====

let expandedStack = new Set(); // "lane:stationId" のセットで展開状態を保持

function groupTrainsByLaneStation(trains) {
  const map = new Map(); // key: `${lane}:${stationId}` -> trains[]
  for (const t of trains) {
    const key = `${t.lane}:${t.stationId}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  return map;
}

function formatDelay(sec) {
  const min = Math.floor(sec / 60);
  return `${min}分遅れ`;
}

// ピクセル調の電車アイコン(角ばった車体・屋根の突起・下端で車体と一体化する車輪)
// currentColor を使うので、.train-icon 側の color で色を制御する
const TRAIN_ICON_SVG = `
<svg viewBox="0 0 140 74" xmlns="http://www.w3.org/2000/svg">
  <rect x="14" y="8" width="6" height="8" fill="currentColor"/>
  <rect x="120" y="8" width="6" height="8" fill="currentColor"/>
  <rect x="6" y="14" width="128" height="44" rx="4" fill="currentColor"/>
  <rect x="18" y="24" width="18" height="18" fill="var(--panel-bg,#fff)"/>
  <rect x="46" y="24" width="18" height="18" fill="var(--panel-bg,#fff)"/>
  <rect x="76" y="24" width="18" height="18" fill="var(--panel-bg,#fff)"/>
  <rect x="104" y="24" width="18" height="18" fill="var(--panel-bg,#fff)"/>
  <circle cx="34" cy="58" r="11" fill="currentColor"/>
  <circle cx="106" cy="58" r="11" fill="currentColor"/>
</svg>`;

function trainIconHTML(extraClass) {
  return `<span class="train-icon ${extraClass}" aria-hidden="true">${TRAIN_ICON_SVG}</span>`;
}

function trainBadgeHTML(t) {
  const flipClass = t.lane === "down" ? "train-icon--flip" : "";
  // 駅間走行中は、出発駅の列から次駅側へ半マス(駅間の中央)ずらして表示する
  const dir = t.betweenDir || 0;
  const betweenAttr = dir !== 0 ? ` data-between="1" style="--between-dir:${dir}"` : "";

  if (!t.typeLabel) {
    // 回送・不明種別: アイコンのみ(グレー)
    return `<div class="train-stack-item"${betweenAttr}>
      ${trainIconHTML(`train-icon--unknown ${flipClass}`)}
    </div>`;
  }
  const destHTML = t.destName ? `<span class="train-badge__dest">${escapeHTML(t.destName)}</span>` : "";
  const delayHTML = t.delaySec >= DELAY_THRESHOLD_SEC
    ? `<div class="delay-bubble">
         <div class="delay-bubble__text">${formatDelay(t.delaySec)}</div>
         <div class="delay-bubble__tail"></div>
       </div>`
    : "";
  return `<div class="train-stack-item"${betweenAttr}>
    <div class="train-badge">
      <span class="train-badge__number">${escapeHTML(t.trainNumber)}</span>
      <span class="train-badge__type" style="background:${t.typeBg};color:${t.typeFg}">${escapeHTML(t.typeLabel)}</span>
      ${destHTML}
    </div>
    <div class="train-with-delay">
      ${delayHTML}
      ${trainIconHTML(flipClass)}
    </div>
  </div>`;
}

function stackHTML(trains, lane, stationId) {
  if (!trains || trains.length === 0) return "";
  const key = `${lane}:${stationId}`;
  const expanded = expandedStack.has(key);
  if (trains.length <= STACK_VISIBLE_MAX || expanded) {
    return trains.map(trainBadgeHTML).join("");
  }
  const visible = trains.slice(0, STACK_VISIBLE_MAX - 1);
  const restCount = trains.length - visible.length;
  return `${visible.map(trainBadgeHTML).join("")}
    <button class="more-badge" data-stack-key="${key}">+${restCount}本</button>`;
}

function escapeHTML(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function render(trains, infoList) {
  const board = document.getElementById("board");

  if (lastError) {
    board.innerHTML = `<div class="diag diag--error">
      <strong>取得エラー</strong><br>${escapeHTML(lastError)}
    </div>`;
    renderBanner(infoList);
    return;
  }

  if (getApiKey() && trains.length === 0) {
    board.innerHTML = `<div class="diag">
      APIからのデータは0件でした（現在この路線区間に列車がいないか、
      <code>odpt:railDirection</code> / <code>odpt:fromStation</code> の値が
      stations.js の定義と一致していない可能性があります。
      ブラウザのDevToolsコンソールに詳細ログを出力しています）。
    </div>`;
    renderBanner(infoList);
    return;
  }

  const grouped = groupTrainsByLaneStation(trains);

  const upperCols = STATIONS.map((s) => {
    const list = grouped.get(`up:${s.id}`) || [];
    return `<div class="station-col">${stackHTML(list, "up", s.id)}</div>`;
  }).join("");

  const dotCols = STATIONS.map((s) => {
    return `<div class="station-dot-col"><div class="station-dot">${s.no}</div></div>`;
  }).join("");

  const nameCols = STATIONS.map((s) => {
    return `<div class="station-name">${escapeHTML(s.name)}</div>`;
  }).join("");

  const lowerCols = STATIONS.map((s) => {
    const list = grouped.get(`down:${s.id}`) || [];
    return `<div class="station-col">${stackHTML(list, "down", s.id)}</div>`;
  }).join("");

  board.innerHTML = `
    <div class="board-inner">
      <div class="lane-row lane-row--upper">${upperCols}</div>
      <div class="spine-row">
        <div class="spine-line"></div>
        <div class="spine-grid">${dotCols}</div>
      </div>
      <div class="name-row">${nameCols}</div>
      <div class="lane-row lane-row--lower">${lowerCols}</div>
    </div>
  `;

  board.querySelectorAll(".more-badge").forEach((btn) => {
    btn.addEventListener("click", () => {
      expandedStack.add(btn.dataset.stackKey);
      render(trains, infoList);
    });
  });

  renderBanner(infoList);
}

// 画面上部の運行情報の帯。異常があれば赤、平常運転のときは緑で、いずれも運行情報を表示する。
// 運行情報が取得できていない（0件）ときだけ非表示にする（理由は画面下の状態表示で確認できる）。
function renderBanner(infoList) {
  const banner = document.getElementById("info-banner");
  const textEl = document.getElementById("info-banner__text");
  const iconEl = document.getElementById("info-banner__icon");
  if (!infoList || infoList.length === 0) {
    banner.hidden = true;
    return;
  }
  const abnormal = infoList.filter((i) => !i.isNormal);
  const hasAbnormal = abnormal.length > 0;
  const shown = hasAbnormal ? abnormal : infoList;
  const texts = [...new Set(shown.map((i) => i.text))];   // 同じ本文の重複は1つにまとめる
  textEl.textContent = `運行情報　${texts.join(" ／ ")}`;
  iconEl.textContent = hasAbnormal ? "\u26A0" : "\u2713";
  banner.classList.toggle("info-banner--normal", !hasAbnormal);
  banner.hidden = false;
}

function updateClock() {
  const el = document.getElementById("updated-time");
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  el.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

// フッターの状態表示。列車位置と運行情報の状態を別々に持ち、両方を並べて出す
const connState = { train: { msg: "", err: false }, info: { msg: "", err: false } };
function refreshConnStatus() {
  const el = document.getElementById("conn-status");
  const parts = [connState.train.msg, connState.info.msg].filter(Boolean);
  el.textContent = parts.join(" / ");
  el.classList.toggle("is-error", connState.train.err || connState.info.err);
}
function setConnStatus(msg, isError) {
  connState.train = { msg, err: !!isError };
  refreshConnStatus();
}
function setInfoStatus(msg, isError) {
  connState.info = { msg, err: !!isError };
  refreshConnStatus();
}

// ===== 確認用パネル（URL末尾に ?debug=1 を付けると表示） =====

function renderDebug() {
  if (!/[?&]debug\b/.test(location.search)) return;
  let el = document.getElementById("debug-panel");
  if (!el) {
    el = document.createElement("div");
    el.id = "debug-panel";
    document.body.appendChild(el);
  }
  const t = dbg.train, i = dbg.info;
  const key = getApiKey();
  const fmt = (v) => (v === null ? "-" : v);
  el.textContent = [
    `版数: ${APP_VERSION}`,
    `接続先: ${getApiBase()}`,
    `トークン: ${key ? `設定あり(${key.length}文字)` : "未設定(サンプル表示)"}`,
    `── 列車位置 ──`,
    `取得: ${fmt(t.raw)}件 / 表示対象: ${fmt(t.shown)}件`,
    ...(t.dropped && t.dropped.length
      ? [`表示されない列車(${t.raw - t.shown}件):`, ...t.dropped.map((x) => `  ${x}`)]
      : []),
    t.err ? `エラー: ${t.err}` : "エラー: なし",
    `── 運行情報 ──`,
    `取得: ${fmt(i.raw)}件 / この路線に該当: ${fmt(i.matched)}件`,
    `平常: ${fmt(i.normal)}件 / 異常: ${fmt(i.abnormal)}件`,
    `常磐関連railway: ${i.jobanLike && i.jobanLike.length ? i.jobanLike.join(", ") : "なし"}`,
    ...(i.items && i.items.length ? i.items.map((x) => `  ${x}`) : []),
    i.err ? `エラー: ${i.err}` : "エラー: なし",
    `更新: ${new Date().toLocaleTimeString("ja-JP")}`,
  ].join("\n");
}

// ===== ポーリング =====

let latestTrains = [];
let latestInfo = [];
let lastError = null;

async function pollTrains() {
  try {
    latestTrains = await fetchTrains();
    lastError = null;
    updateClock();
    setConnStatus("", false);
  } catch (e) {
    console.error(e);
    lastError = e.message || String(e);
    dbg.train.err = lastError;
    setConnStatus("列車位置の取得に失敗しました", true);
  }
  render(latestTrains, latestInfo);
  renderDebug();
}

async function pollInformation() {
  try {
    latestInfo = await fetchTrainInformation();
  } catch (e) {
    console.error(e);
    dbg.info.err = e.message || String(e);
    setInfoStatus("運行情報の取得に失敗しました", true);
  }
  render(latestTrains, latestInfo);
  renderDebug();
}

function startPolling() {
  pollTrains();
  pollInformation();
  setInterval(pollTrains, TRAIN_POLL_MS);
  setInterval(pollInformation, INFO_POLL_MS);
}

// ===== 設定パネル =====

function initSettings() {
  const btn = document.getElementById("settings-btn");
  const panel = document.getElementById("settings-panel");
  const input = document.getElementById("api-key-input");
  const save = document.getElementById("settings-save");
  const close = document.getElementById("settings-close");
  const themeToggle = document.getElementById("theme-toggle-input");

  const baseInput = document.getElementById("api-base-input");
  input.value = getApiKey();
  baseInput.value = localStorage.getItem("odpt_api_base_joban") || "";
  themeToggle.checked = localStorage.getItem("theme") === "dark";

  btn.addEventListener("click", () => { panel.hidden = false; });
  close.addEventListener("click", () => { panel.hidden = true; });
  save.addEventListener("click", () => {
    localStorage.setItem("odpt_api_key_joban", input.value.trim());
    const base = baseInput.value.trim();
    if (base) localStorage.setItem("odpt_api_base_joban", base);
    else localStorage.removeItem("odpt_api_base_joban");
    location.reload();
  });
  themeToggle.addEventListener("change", () => {
    const isDark = themeToggle.checked;
    localStorage.setItem("theme", isDark ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  });
}

// ===== 初期化 =====

window.addEventListener("DOMContentLoaded", () => {
  console.log(`[${APP_VERSION}] 起動`);
  initSettings();
  startPolling();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.error("SW登録失敗", e));
  }
});
