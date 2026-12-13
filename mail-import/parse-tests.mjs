// parseDonationEmail のテスト。実メールの形式を匿名化したサンプルで検証する。
// 個人情報（氏名・住所・電話番号・受注番号・寄付受付番号）は含めない。
// 使い方: node mail-import/parse-tests.mjs （終了コード 0 = 全件合格）
import { parseDonationEmail } from "./parse.mjs";

let pass = 0;
let fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
}

// サンプル1: サポートセンターの申込承りメール（B形式）
// 実例: 北海道大樹町、10,000円、寄付受付番号 20261206… に基づく匿名化サンプル
const sampleB = `
田中 様

北海道大樹町へのふるさと納税をお申込みいただき、ありがとうございます。
以下の通り、ふるさと納税のお申し込みを承りました。

■寄付受付番号　　：　2026120600141073140
■寄付先自治体　　：　北海道大樹町
■寄付金額　　　　：　10,000円

■お礼品
　お礼品名　：　カウベルアイスクリームセット9種16個
`;
eq("B形式: 自治体・金額・日付", parseDonationEmail(sampleB), {
  municipality: "北海道大樹町", amount: 10000, date: "2026-12-06", source: "B", confidence: "high",
});

// サンプル2: 自治体ショップの注文メール（A形式）
// 実例: 島根県浜田市、12,000円、[日時] 2026-12-05 23:18:50 に基づく匿名化サンプル
const sampleA = `
この度は、島根県浜田市に寄附のご申請を賜り誠にありがとうございます。

[受注番号] 361143-20261205-0685424710
[日時] 2026-12-05 23:18:50
[支払方法] クレジットカード 一括払い

[商品]
      ノドグロ炙り漬け丼の具
      価格 12,000(円) x 1(個) = 12,000(円) (税込、送料無料)

お支払い金額(税込)   12,000(円)
`;
eq("A形式: 自治体・金額・日付", parseDonationEmail(sampleA), {
  municipality: "島根県浜田市", amount: 12000, date: "2026-12-05", source: "A", confidence: "high",
});

// サンプル3: 自治体の受付完了メール（C形式）
// 実例: 北海道えりも町、10,000円、Date ヘッダ 2026-09-06 に基づく匿名化サンプル
const sampleC = `
北海道えりも町ふるさと納税サポート室でございます。
この度はえりも町にご寄附いただき、誠にありがとうございます。
ご寄附の受付が完了しましたので、お知らせ致します。

▼寄附申込情報
■寄附金額10000 円
■謝礼品 訳あり 日高だし昆布
`;
eq("C形式: 自治体・金額・日付（Dateヘッダ）", parseDonationEmail(sampleC, { dateHeader: "Sun, 6 Sep 2026 14:01:27 +0900" }), {
  municipality: "えりも町", amount: 10000, date: "2026-09-06", source: "C", confidence: "high",
});

// サンプル4: 日付が取れない場合は medium 扱い（C形式・Dateヘッダなし）
eq("C形式: 日付なしは medium", parseDonationEmail(sampleC), {
  municipality: "えりも町", amount: 10000, date: null, source: "C", confidence: "medium",
});

// サンプル5: 寄付メールでないものは null（お礼品発送メールなど）
eq("非寄付メールは null", parseDonationEmail("お礼品を発送いたしました。伝票番号 502265142341"), null);
eq("空文字は null", parseDonationEmail(""), null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
