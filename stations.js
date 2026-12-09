// JR常磐線（各駅停車）列車走行位置PWA — 路線固有のデータ定義
//
// ★重要: このファイルのID類(方向・種別・駅ID・行き先)は、浅草線版のように実データで
// 確認できたものではなく、ODPTの命名慣習と資料からの推測を含みます。
// railway の ID（odpt.Railway:JR-East.JobanLocal）だけはODPTのデータカタログで確認済みです。
// 表示がおかしい場合は、ブラウザのコンソールに出る警告
//   [railDirection未対応] / [trainType未対応] / [destination未解決]
// の内容を元に、このファイルを直してください。

// ---- 路線の識別子（app.js から参照） ----
const LINE_OPERATOR = "odpt.Operator:JR-East";
const LINE_RAILWAY = "odpt.Railway:JR-East.JobanLocal";   // カタログで確認済み
// 運行情報(odpt:TrainInformation)の事業者ID。JR東日本の運行情報は「JR東日本アイステイションズ」が
// 提供しており、事業者IDは JR-East ではなく jre-is（データカタログ記載のURLで確認済み）。
// ※これも「チャレンジ2026限定」で、列車位置と同じチャレンジ用APIに同じトークンで接続する。
const LINE_INFO_OPERATOR = "odpt.Operator:jre-is";
const LINE_RAILWAY_KEY = "JobanLocal";                    // TrainInformation の絞り込み用
const LINE_STATION_PREFIX = "JR-East.JobanLocal";         // odpt.Station:JR-East.JobanLocal.XXXX

// 常磐線各駅停車 駅一覧（北千住 → 取手の順。左から右へ並ぶ）
// id は odpt:Station の末尾。大文字小文字は区別しない。
// 駅番号は JR東日本の駅ナンバリング（綾瀬 JL19 〜 取手 JL32）。
// 北千住は千代田線との乗り入れ起点（千代田線の駅番号 C18）で、
// ODPTのデータにこの駅が含まれない場合は、列車が表示されない列になるだけで害はありません。
const STATIONS = [
  { id: "KitaSenju", name: "北千住", no: "C18" },
  { id: "Ayase",     name: "綾瀬",   no: "JL19" },
  { id: "Kameari",   name: "亀有",   no: "JL20" },
  { id: "Kanamachi", name: "金町",   no: "JL21" },
  { id: "Matsudo",   name: "松戸",   no: "JL22" },
  { id: "KitaMatsudo", name: "北松戸", no: "JL23" },
  { id: "Mabashi",   name: "馬橋",   no: "JL24" },
  { id: "ShinMatsudo", name: "新松戸", no: "JL25" },
  { id: "KitaKogane", name: "北小金", no: "JL26" },
  { id: "MinamiKashiwa", name: "南柏", no: "JL27" },
  { id: "Kashiwa",   name: "柏",     no: "JL28" },
  { id: "KitaKashiwa", name: "北柏", no: "JL29" },
  { id: "Abiko",     name: "我孫子", no: "JL30" },
  { id: "Tennodai",  name: "天王台", no: "JL31" },
  { id: "Toride",    name: "取手",   no: "JL32" },
];

// odpt:railDirection の値 → レーン（"up"=取手方面/上段・右向き, "down"=北千住・千代田線方面/下段・左向き）
// JR東日本のデータは Inbound(上り) / Outbound(下り) 形式が一般的（列車によって null の場合あり）。
// 実データと違う場合は、コンソールの [railDirection未対応] の値をここに追加すること。
const DIRECTION_LANE = {
  "odpt.RailDirection:Outbound": "up",
  "odpt.RailDirection:Inbound": "down",
};

// 列車種別 → { label, bg, fg }   ※すべて未確認（推測）。色は仮置きなので好みで変更してください。
// JR常磐線（各駅停車）は千代田線・小田急線と直通運転するため、基本は「各駅停車」で、
// 一部に小田急の種別（通勤準急など）が現れる想定。
// 事業者名の接頭辞（JR-East / TokyoMetro / Odakyu）が付く形と付かない形をすべて登録している。
const _TYPE_BASE = {
  Local:                { label: "各駅停車", bg: "#000000", fg: "#ffffff" },
  SemiExpress:          { label: "準急",     bg: "#2E7D32", fg: "#ffffff" },
  CommuterSemiExpress:  { label: "通勤準急", bg: "#66BB6A", fg: "#ffffff" },
  Express:              { label: "急行",     bg: "#1E5FCC", fg: "#ffffff" },
  CommuterExpress:      { label: "通勤急行", bg: "#4A7FD9", fg: "#ffffff" },
  Rapid:                { label: "快速",     bg: "#EC407A", fg: "#ffffff" },
};
const TRAIN_TYPE_STYLE = {};
for (const [name, style] of Object.entries(_TYPE_BASE)) {
  for (const prefix of ["JR-East.", "TokyoMetro.", "Odakyu.", ""]) {
    TRAIN_TYPE_STYLE[`odpt.TrainType:${prefix}${name}`] = style;
  }
}

// 不明・回送などフォールバック
const UNKNOWN_TYPE_STYLE = { label: null, bg: null, fg: null };

// 直通先（千代田線・小田急線）の行き先駅名テーブル。
// odpt:destinationStation の「駅ID末尾」(例: "odpt.Station:Odakyu.Odawara.HonAtsugi" → "HonAtsugi")
// で引く。事業者・路線名の違いに左右されない。大文字小文字は区別しない。
// ここに無い駅は行き先欄が非表示になり、コンソールに [destination未解決] が出るので、
// その駅IDを追記すること。
const OTHER_STATION_SHORT_NAMES = {
  // 千代田線
  YoyogiUehara: "代々木上原",
  YoyogiKoen: "代々木公園",
  MeijiJingumae: "明治神宮前",
  Omotesando: "表参道",
  Otemachi: "大手町",
  NishiNippori: "西日暮里",
  Machiya: "町屋",
  KitaAyase: "北綾瀬",
  Ayase: "綾瀬",
  KitaSenju: "北千住",
  // 小田急
  Shimokitazawa: "下北沢",
  SeijoGakuenmae: "成城学園前",
  Kyodo: "経堂",
  SagamiOno: "相模大野",
  Machida: "町田",
  Noborito: "登戸",
  ShinYurigaoka: "新百合ヶ丘",
  Karakida: "唐木田",
  HonAtsugi: "本厚木",
  Ebina: "海老名",
  Isehara: "伊勢原",
  Odawara: "小田原",
};

// フルID完全一致で上書きしたい場合用（通常は空でよい）
const OTHER_OPERATOR_STATION_NAMES = {};
