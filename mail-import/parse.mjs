// 楽天ふるさと納税の寄付完了メールから寄付情報を抽出する（依存なし）
//
// 対応する実メールの形式（2026-09 / 2026-12 の実メールから確認）：
//   A. 自治体ショップの注文メール: [日時] 2026-12-05 23:18:50 /
//      「島根県浜田市に寄附」/ 価格 12,000(円) / お支払い金額(税込) 12,000(円)
//   B. サポートセンターの申込承りメール: ■寄付先自治体：北海道大樹町 /
//      ■寄付金額：10,000円 / ■寄付受付番号：2026120600141073140
//   C. 自治体の受付完了メール: 「えりも町にご寄附」/ ■寄附金額10000 円
//
// 使い方: parseDonationEmail(text, { dateHeader })
//   dateHeader: メールの Date ヘッダ（形式 C など本文に日付がない場合の代替）
// 戻り値: { municipality, amount, date, source, confidence }
//   municipality: 例 "北海道大樹町" / "島根県浜田市" / "北海道えりも町"
//   amount: 円（数値）
//   date: "YYYY-MM-DD"（分からなければ null）
//   source: どのパターンで抽出したか（"A" / "B" / "C" / "mixed"）
//   confidence: "high"（自治体・金額・日付が全部ある）/ "medium"（日付なし）
// 抽出できない場合は null を返す（理由は result.error ではなく null + 別途
// parseDonationEmail.lastError に入る）。

function cleanAmount(s) {
  return parseInt(s.replace(/,/g, ""), 10);
}

function cleanMuni(s) {
  return s
    .replace(/[\s　]+/g, "")
    .replace(/^(この度は|このたびは|この度|このたび)/, "")
    .replace(/[。、．,]+$/, "");
}

// 自治体名の抽出（優先順）
function extractMunicipality(text) {
  // B: ■寄付先自治体：北海道大樹町
  let m = /■寄付先自治体\s*[:：]\s*([^\n\r]+)/.exec(text);
  if (m) return { name: cleanMuni(m[1]), pattern: "B" };
  // A/C: 「島根県浜田市に寄附」「えりも町にご寄附」「球磨村へふるさと寄附」
  m = /([^\s\n\r、。]{2,20}(?:都|道|府|県)[^\s\n\r、。]{1,12}(?:市|町|村))に(?:ご)?寄附/.exec(text);
  if (m) return { name: cleanMuni(m[1]), pattern: "A" };
  m = /(?:^|[は、。、\s])([^\s\n\r、。]{2,12}(?:市|町|村))に(?:ご)?寄附/.exec(text);
  if (m) return { name: cleanMuni(m[1]), pattern: "C" };
  m = /(?:^|[は、。、\s])([^\s\n\r、。]{2,12}(?:市|町|村))へふるさと/.exec(text);
  if (m) return { name: cleanMuni(m[1]), pattern: "C" };
  // B系の別表現: ■寄付先：北海道大樹町 / 寄付先自治体：...
  m = /寄付先(?:自治体)?\s*[:：]\s*([^\s\n\r、。]{2,20}(?:市|町|村))/.exec(text);
  if (m) return { name: cleanMuni(m[1]), pattern: "B" };
  return null;
}

// 金額の抽出（優先順。商品価格ではなく寄付金額・支払金額を優先）
function extractAmount(text) {
  let m = /■寄付金額\s*[:：]\s*([\d,]+)\s*円/.exec(text);
  if (m) return { amount: cleanAmount(m[1]), pattern: "B" };
  m = /■寄附金額\s*([\d,]+)\s*円/.exec(text);
  if (m) return { amount: cleanAmount(m[1]), pattern: "C" };
  m = /お支払い金額\(税込\)\s*([\d,]+)\(円\)/.exec(text);
  if (m) return { amount: cleanAmount(m[1]), pattern: "A" };
  m = /価格\s+([\d,]+)\(円\)\s*x\s*1\(個\)/.exec(text);
  if (m) return { amount: cleanAmount(m[1]), pattern: "A" };
  return null;
}

// 日付の抽出
function extractDate(text, dateHeader) {
  // A: [日時] 2026-12-05 23:18:50
  let m = /\[日時\]\s*(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // B: ■寄付受付番号：2026120600141073140（先頭8桁が YYYYMMDD）
  m = /■寄付受付番号\s*[:：]\s*(\d{4})(\d{2})(\d{2})\d+/.exec(text);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // Date ヘッダ（例: Sun, 6 Sep 2026 14:01:27 +0900）
  // タイムゾーン変換で日付がずれないよう、文字列から直接読む。
  if (dateHeader) {
    const months = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
    const hm = /(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})/.exec(dateHeader);
    if (hm) return `${hm[3]}-${months[hm[2]]}-${hm[1].padStart(2, "0")}`;
  }
  return null;
}

export function parseDonationEmail(text, opts = {}) {
  if (!text || typeof text !== "string") return null;
  const muni = extractMunicipality(text);
  const amt = extractAmount(text);
  if (!muni || !amt || Number.isNaN(amt.amount) || amt.amount < 1000) return null;
  const date = extractDate(text, opts.dateHeader);
  return {
    municipality: muni.name,
    amount: amt.amount,
    date,
    source: muni.pattern === amt.pattern ? muni.pattern : "mixed",
    confidence: date ? "high" : "medium",
  };
}
