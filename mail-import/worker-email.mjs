// メール転送取り込みの Cloudflare Worker（プロトタイプ・スケルトン）
//
// 前提（本番で必要なもの — まだ無いのでこのファイルは未検証の設計案）:
//   - 独自ドメイン + Cloudflare Email Routing で import+<token>@<domain> を
//     この Worker の email ハンドラへ振り分ける設定
//   - KV または D1 バインディング（IMPORT_STORE）
//   - シミュレーター側の取り込み確認 API（GET /mail-import/pending?token=...）
//
// 動作:
//   1. 宛先アドレスからトークンを抜く（import+<token>@...）
//   2. メール本文を parseDonationEmail() で解析する
//   3. 解析結果をトークンごとに保存する（★ここはスタブ）
//   4. シミュレーターがトークンで取り込み待ち一覧を読み、ユーザーが確認して追加する
//
// 注意: 転送メールには氏名・住所・電話番号などの個人情報が含まれる。
// 本番化する際は保存期間・削除方法・同意文言を決めること（VERIFICATION.md 参照）。

import { parseDonationEmail } from "./parse.mjs";

// 宛先アドレスからトークンを抜く。例: import+abc123def456@example.jp
// トークンが無い・形式が違うアドレス宛は受け取らない。
export function extractToken(toAddress) {
  if (!toAddress || typeof toAddress !== "string") return null;
  const m = /^import\+([A-Za-z0-9_-]{8,64})@[^@]+$/.exec(toAddress.trim().toLowerCase());
  return m ? m[1] : null;
}

// メール本文の文字コード・ quoted-printable 等は Email Routing が
// デコードしたテキストを渡す前提。ここではプレーンテキストを受け取る。
export async function handleForwardedEmail({ to, rawText, dateHeader, store }) {
  const token = extractToken(to);
  if (!token) return { ok: false, error: "no-token" };

  const parsed = parseDonationEmail(rawText, { dateHeader });
  if (!parsed) return { ok: false, token, error: "unparsable" };

  const record = {
    ...parsed,
    receivedAt: new Date().toISOString(),
    status: "pending",
  };

  // ★ STUB: 本番では KV / D1 に保存する。プロトタイプでは保存しない。
  // 例（KV）:
  //   const key = `import:${token}:${Date.now()}`;
  //   await store.put(key, JSON.stringify(record), { expirationTtl: 60 * 60 * 24 * 30 });
  // 例（D1）:
  //   await store.prepare(
  //     "INSERT INTO mail_imports (token, municipality, amount, date, received_at, status) VALUES (?, ?, ?, ?, ?, 'pending')"
  //   ).bind(token, parsed.municipality, parsed.amount, parsed.date, record.receivedAt).run();
  if (store && typeof store.put === "function") {
    await store.put(`import:${token}:${Date.now()}`, JSON.stringify(record));
  }

  return { ok: true, token, record };
}

// Cloudflare Workers の email ハンドラ（本番のエントリポイント）。
// wrangler.toml に [email] ルーティングと IMPORT_STORE バインディングが必要。
export default {
  async email(message, env) {
    const to = message.to;
    // message.raw は ReadableStream。テキスト化してから解析する。
    const rawText = await new Response(message.raw).text();
    const dateHeader = message.headers.get("date") || undefined;
    const result = await handleForwardedEmail({
      to,
      rawText,
      dateHeader,
      store: env.IMPORT_STORE, // ★未設定の場合は保存をスキップする（上記 STUB 参照）
    });
    if (!result.ok) {
      // パース失敗メールは破棄せず、後から確認できるようログだけ残す。
      // （本番では専用の dead-letter 保存を検討すること）
      console.warn("mail-import rejected", { to, error: result.error });
    }
  },
};
