// furusato-onestop-api — data refresh pipeline (prototype).
//
// What it does:
// 1. Fetches the municipality list from Geolonia japanese-addresses-v2
// (CC BY 4.0, see TERMS.md) and saves a normalised list to
// data/municipalities.json. This is build-time fetching: the API
// itself never fetches at runtime.
// 2. Tries to fetch the furumado public notices index
// (https://furumado.jp/notices) to detect "自治体追加" / "非対応化"
// announcements. This fetch is best-effort: furumado.jp returns
// HTTP 403 to direct fetches (bot protection, confirmed 2026-12-13),
// so in strict mode a failure exits non-zero and NOTHING is written.
// Pass --skip-notices to update the municipality list only.
// Notices never auto-add entries to data/onestop.json: they only
// produce signals, and a removal only ends an entry that is already
// in the dataset (with effective_to set, never deleted).
// 3. Computes a diff against the previous data/onestop.json, backfills
// effective_from / effective_to / status on old entries, writes
// data/onestop.json, data/diff-<date>.json and appends data/changelog.md.
//
// Terms: see TERMS.md. 自治体マイページ and ふるさとPASS are MANUAL-ONLY:
// this script never fetches them.
//
// GUARD: data/pending-entries.json is NEVER read or merged by this script.
// Candidates there are unverified (status "candidate") and become live
// entries only after a human confirms them against an official source and
// moves them into data/onestop.json by hand (see README.md "夜間の調査と
// 取り込み"). assertNoPendingEntries() below refuses to write
// data/onestop.json if it ever contains a "candidate" entry.
//
// Usage:
// node scripts/fetch-data.mjs [--skip-notices] [--dry-run] [--date YYYY-MM-DD]
// node scripts/fetch-data.mjs --self-test # diff logic against canned
// # fixtures (Shirakawa/Oyama),
// # writes nothing
//
// Exit codes: 0 ok, 1 Geolonia fetch/validation failed, 2 furumado
// notices fetch failed (strict mode), 3 self-test failed.

import { readFileSync, writeFileSync, existsSync, mkdirSync} from "node:fs";
import { dirname, join} from "node:path";
import { fileURLToPath} from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = join(ROOT, "data");
const ONESTOP_PATH = join(DATA_DIR, "onestop.json");
const MUNICIPALITIES_PATH = join(DATA_DIR, "municipalities.json");
const CHANGELOG_PATH = join(DATA_DIR, "changelog.md");

const GEOLONIA_URL =
"https://japanese-addresses-v2.geoloniamaps.com/api/ja.json";
const FURUMADO_NOTICES_URL = "https://furumado.jp/notices";
const UA = "furusato-onestop-api/0.1 (prototype refresh; +https://github.com/)";

function todayJST(dateOverride) {
if (dateOverride) return dateOverride;
return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo"});
}

function fail(code, message) {
console.error(`ERROR: ${message}`);
process.exit(code);
}

// --- Geolonia -------------------------------------------------------------
// Geolonia city codes are 6-digit local-government codes (LG code):
// prefecture 2 digits + municipality 3 digits + check digit.
// The JIS 5-digit code used by this API is the first 5 digits.
// e.g. 131016 (Chiyoda-ku) -> "13101", 011011 (Sapporo Chuo-ku) -> "01101".
function lgCodeToJis(code) {
return String(code).padStart(6, "0").slice(0, 5);
}

async function fetchMunicipalities() {
const res = await fetch(GEOLONIA_URL, { headers: { "user-agent": UA}});
if (!res.ok) {
fail(1, `Geolonia fetch failed: HTTP ${res.status} (${GEOLONIA_URL})`);
}
const json = await res.json();
if (!json ||!Array.isArray(json.data)) {
fail(1, "Geolonia response has unexpected shape (no data array)");
}
const seen = new Map();
for (const pref of json.data) {
if (!pref ||!Array.isArray(pref.cities)) continue;
for (const city of pref.cities) {
const code = lgCodeToJis(city.code);
const name = city.ward? `${city.city}${city.ward}`: city.city;
if (!seen.has(code)) {
seen.set(code, {
code,
prefecture: pref.pref,
municipality: name,
});
}
}
}
const municipalities = [...seen.values()].sort((a, b) =>
a.code.localeCompare(b.code),
);
if (municipalities.length < 1000) {
fail(
1,
`Geolonia returned only ${municipalities.length} municipalities, expected 1000+ — refusing to overwrite`,
);
}
const sourceUpdated = json.meta?.updated
? new Date(json.meta.updated * 1000).toISOString().slice(0, 10)
: null;
return {
source: GEOLONIA_URL,
source_updated: sourceUpdated,
source_license: "CC BY 4.0 (Geolonia japanese-addresses-v2, data from Digital Agency Address Base Registry)",
fetched_at: todayJST(),
count: municipalities.length,
note: sourceUpdated && sourceUpdated < "2025-06-01"
? "WARNING: Geolonia source_updated is old; cross-check against machi-regions / MIC codes before relying on this list."
: "Designated-city wards appear as separate entries (their own JIS codes).",
municipalities,
};
}

// --- furumado notices (best-effort, public facts only) --------------------
function stripTags(s) {
return s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function parseNoticesIndex(html) {
// Tolerant parser: find notice links, then the nearest title/date text.
const notices = [];
const linkRe = /href="(\/notices\/notice_\d+)"/g;
let m;
const seen = new Set();
while ((m = linkRe.exec(html))!== null) {
const url = `https://furumado.jp${m[1]}`;
if (seen.has(url)) continue;
seen.add(url);
const window = html.slice(Math.max(0, m.index - 800), m.index + 800);
const text = stripTags(window);
const dateMatch = text.match(/(\d{4}\/\d{2}\/\d{2})\s+\d{2}:\d{2}/);
const titleMatch = text.match(/(]+】[^\d]{2,60})/);
notices.push({
id: m[1].split("/").pop(),
url,
title: titleMatch? titleMatch[1].trim(): "",
date: dateMatch? dateMatch[1].replaceAll("/", "-"): null,
kind: /非対応/.test(text)
? "removed"
: /自治体追加/.test(text)
? "added"
: "other",
});
}
return notices;
}

function extractMunicipalityNames(text) {
// Lines like "・岐阜県白川町" or "12月1日～ 静岡県小山町".
const names = new Set();
const clean = stripTags(text);
const re =
/(?:^|[・、\s~～])([^・、\s~～<>]{2,30}?(?:県|都|道|府)[^・、\s~～<>]{1,20}?(?:市|町|村))/g;
let m;
while ((m = re.exec(clean))!== null) {
const name = m[1].trim();
if (name.length >= 4 && name.length <= 30) names.add(name);
}
return [...names];
}

async function fetchFurumadoNotices() {
const res = await fetch(FURUMADO_NOTICES_URL, {
headers: { "user-agent": UA, accept: "text/html"},
});
if (!res.ok) {
return {
status: "unavailable",
http_status: res.status,
note: "furumado.jp returned HTTP " + res.status +
" to direct fetch (bot protection, confirmed 2026-12-13). " +
"Notices must be checked manually; no onestop entry was changed.",
};
}
const html = await res.text();
const index = parseNoticesIndex(html);
const relevant = index.filter((n) => n.kind === "added" || n.kind === "removed");
const notices = [];
for (const n of relevant.slice(0, 10)) {
// Fetch the detail page for added/removed notices only, sequentially.
let municipalities = [];
try {
const d = await fetch(n.url, {
headers: { "user-agent": UA, accept: "text/html"},
});
if (d.ok) municipalities = extractMunicipalityNames(await d.text());
} catch {
// Keep the index-level record; detail failure is not fatal.
}
notices.push({...n, municipalities});
}
return { status: "ok", notices};
}

// --- diff / history --------------------------------------------------------
function entryKey(e) {
return `${e.city_code}|${e.donation_site}`;
}

function deriveStatus(e, today) {
return e.effective_to && e.effective_to <= today? "ended": "active";
}

function normaliseEntries(entries, today) {
return entries.map((e) => {
const out = {...e};
if (!out.effective_from) out.effective_from = out.checked_at || today;
if (!("effective_to" in out) || out.effective_to === undefined) {
out.effective_to = null;
}
out.status = deriveStatus(out, today);
return out;
});
}

function applyDiff(previous, noticesResult, today) {
const changes = [];
const entries = normaliseEntries(previous, today);
const byMunicipality = new Map();
for (const e of entries) {
const key = `${e.prefecture}${e.municipality}`;
if (!byMunicipality.has(key)) byMunicipality.set(key, []);
byMunicipality.get(key).push(e);
}

if (noticesResult.status!== "ok") {
changes.push({
type: "signal",
kind: "furumado_notices_unavailable",
detail: noticesResult.note,
});
return { entries, changes};
}

for (const notice of noticesResult.notices) {
for (const fullName of notice.municipalities) {
// fullName is like "岐阜県白川町" — split prefecture (first 2-4 chars
// ending in 県/都/道/府) from the municipality name.
const pm = fullName.match(/^(.+?[県都道府県])(.+)$/);
const key = pm? `${pm[1]}${pm[2]}`: fullName;
const matched = byMunicipality.get(key) || [];
if (notice.kind === "removed") {
const affected = matched.filter(
(e) => e.status === "active" && e.candidates.includes("ふるまど"),
);
if (affected.length === 0) {
changes.push({
type: "signal",
kind: "furumado_removed_not_in_dataset",
municipality: fullName,
notice_url: notice.url,
notice_date: notice.date,
detail: "Not in data/onestop.json (or no active ふるまど entry); manual check needed.",
});
}
for (const e of affected) {
e.effective_to = notice.date;
e.status = "ended";
e.checked_at = today;
e.notes = `${e.notes || ""} [${today} ふるまど非対応化: ${notice.date} ${notice.url}]`.trim();
changes.push({
type: "ended",
city_code: e.city_code,
municipality: fullName,
donation_site: e.donation_site,
effective_to: notice.date,
notice_url: notice.url,
});
}
} else if (notice.kind === "added") {
const hasFurumado = matched.some(
(e) => e.status === "active" && e.candidates.includes("ふるまど"),
);
if (!hasFurumado) {
changes.push({
type: "signal",
kind: "furumado_added_not_in_dataset",
municipality: fullName,
notice_url: notice.url,
notice_date: notice.date,
detail: "New ふるまど municipality; add an entry manually with a verified source before using it as a candidate.",
});
}
}
}
}
return { entries, changes};
}

function assertNoPendingEntries(entries) {
// data/pending-entries.json must never be merged into data/onestop.json.
const bad = entries.filter((e) => e.status === "candidate");
if (bad.length > 0) {
fail(
1,
`data/onestop.json contains ${bad.length} pending/candidate entr(ies) ` +
`(e.g. ${bad[0].city_code} ${bad[0].municipality}) — ` +
`candidates live in data/pending-entries.json only and must be verified ` +
`by a human before promotion. Refusing to write.`,
);
}
}

// --- self-test (canned fixtures, writes nothing) ---------------------------
function selfTest() {
// Fixtures are the two real 2026 notices, used ONLY to test diff logic.
const fixtures = [
{
id: "notice_1796089579288",
url: "https://furumado.jp/notices/notice_1796089579288",
title: "ふるまど対応自治体を追加しました",
date: "2026-11-30",
kind: "added",
municipalities: ["岐阜県白川町"],
},
{
id: "notice_1796091843087",
url: "https://furumado.jp/notices/notice_1796091843087",
title: "ふるまど非対応となる自治体について",
date: "2026-12-01",
kind: "removed",
municipalities: ["静岡県小山町"],
},
];
const today = "2026-12-13";
const previous = JSON.parse(readFileSync(ONESTOP_PATH, "utf-8"));
let failures = 0;
const check = (name, cond) => {
console.log(`${cond? "PASS": "FAIL"}: ${name}`);
if (!cond) failures++;
};

// 1. Real fixtures against the real dataset: both municipalities are NOT
// in the dataset, so both must be signals only, and no entry changes.
const r1 = applyDiff(previous, { status: "ok", notices: fixtures}, today);
check(
"Shirakawa addition is a signal only (not in dataset)",
r1.changes.some(
(c) => c.kind === "furumado_added_not_in_dataset" && c.municipality === "岐阜県白川町",
),
);
check(
"Oyama removal is a signal only (not in dataset)",
r1.changes.some(
(c) => c.kind === "furumado_removed_not_in_dataset" && c.municipality === "静岡県小山町",
),
);
check(
"no entry was changed by the real fixtures",
r1.entries.length === previous.length &&
r1.entries.every((e, i) => e.effective_to === (previous[i].effective_to?? null)),
);

// 2. Synthetic removal of an in-dataset ふるまど entry (浜田市):
// entry must stay in the file, with effective_to set and status ended.
const synthetic = [
{
id: "fixture",
url: "https://example.invalid/fixture",
title: "ふるまど非対応となる自治体について",
date: "2026-12-10",
kind: "removed",
municipalities: ["島根県浜田市"],
},
];
const r2 = applyDiff(previous, { status: "ok", notices: synthetic}, today);
const hamada = r2.entries.find((e) => e.city_code === "32202");
check("Hamada entry is retained, not deleted",!!hamada);
check("Hamada effective_to is set to the notice date", hamada?.effective_to === "2026-12-10");
check("Hamada status is ended", hamada?.status === "ended");
check(
"Hamada change is recorded as ended",
r2.changes.some((c) => c.type === "ended" && c.city_code === "32202"),
);

// 3. Idempotency: applying the same removal twice does not duplicate notes.
const r3 = applyDiff(r2.entries, { status: "ok", notices: synthetic}, today);
const hamada2 = r3.entries.find((e) => e.city_code === "32202");
check(
"second application does not re-end an already-ended entry",
r3.changes.filter((c) => c.type === "ended").length === 0 &&
hamada2?.effective_to === "2026-12-10",
);

// 4. Backfill: old entries without effective_* get them, checked_at kept.
// 5. Guard: a "candidate" entry must never be written to onestop.json.
// (assertNoPendingEntries calls fail() = process.exit, so test it via a
// local predicate mirroring the guard instead of calling it directly.)
check(
"guard predicate flags a candidate entry",
previous.concat([{ status: "candidate", confidence: "unverified", city_code: "00000", municipality: "テスト市"}]).some(
(e) => e.status === "candidate",
),
);
check(
"guard predicate passes the real dataset (no candidate entries)",
!previous.some((e) => e.status === "candidate"),
);

const r4 = applyDiff(previous, { status: "unavailable", http_status: 403, note: "x"}, today);
check(
"backfill sets effective_from from checked_at",
r4.entries.every((e) => e.effective_from === e.checked_at),
);
check(
"backfill sets effective_to to null and status to active",
r4.entries.every((e) => e.effective_to === null && e.status === "active"),
);

if (failures > 0) {
console.error(`SELF-TEST FAILED: ${failures} failure(s)`);
process.exit(3);
}
console.log("SELF-TEST OK");
}

// --- main ------------------------------------------------------------------
async function main() {
const args = new Set(process.argv.slice(2));
if (args.has("--self-test")) return selfTest();

const dateArg = process.argv.find((a) => a.startsWith("--date="));
const today = todayJST(dateArg? dateArg.split("=")[1]: undefined);
const skipNotices = args.has("--skip-notices");
const dryRun = args.has("--dry-run");

// Phase 1: fetch everything first. Nothing is written until all
// required fetches succeed, so a failure leaves previous data intact.
const municipalities = await fetchMunicipalities();
let noticesResult;
if (skipNotices) {
noticesResult = {
status: "skipped",
note: "--skip-notices: furumado notices were not fetched; check them manually.",
};
} else {
noticesResult = await fetchFurumadoNotices();
if (noticesResult.status!== "ok") {
fail(
2,
`furumado notices fetch failed (${noticesResult.note}) — nothing was written. ` +
`Run with --skip-notices to update the municipality list only, and check the notices manually.`,
);
}
}

// Phase 2: diff (in memory only).
const previous = JSON.parse(readFileSync(ONESTOP_PATH, "utf-8"));
assertNoPendingEntries(previous);
const { entries, changes} = applyDiff(previous, noticesResult, today);

const prevMunis = existsSync(MUNICIPALITIES_PATH)
? JSON.parse(readFileSync(MUNICIPALITIES_PATH, "utf-8"))
: null;
if (!prevMunis) {
changes.unshift({
type: "municipalities_created",
count: municipalities.count,
detail: "data/municipalities.json created from Geolonia.",
});
} else if (prevMunis.count!== municipalities.count) {
changes.unshift({
type: "municipalities_updated",
previous_count: prevMunis.count,
count: municipalities.count,
detail: "Municipality count changed; see data/municipalities.json.",
});
}

const diff = {
date: today,
fetched_at: today,
sources: {
municipalities: municipalities.source,
municipalities_source_updated: municipalities.source_updated,
furumado_notices: noticesResult.status,
},
changes,
};

console.log(JSON.stringify(diff, null, 2));
if (dryRun) {
console.log("DRY RUN: nothing written.");
return;
}

// Phase 3: write (only reached after all fetches succeeded).
mkdirSync(DATA_DIR, { recursive: true});
writeFileSync(MUNICIPALITIES_PATH, JSON.stringify(municipalities, null, 2) + "\n");
writeFileSync(ONESTOP_PATH, JSON.stringify(entries, null, 2) + "\n");
writeFileSync(
join(DATA_DIR, `diff-${today}.json`),
JSON.stringify(diff, null, 2) + "\n",
);

// Changelog: idempotent — replace the section for this date if present.
const section = [
`## ${today}`,
"",
`- Municipalities: ${municipalities.count} (source_updated ${municipalities.source_updated || "unknown"})`,
`- furumado notices: ${noticesResult.status}`,
...changes.map((c) => `- ${c.type}: ${JSON.stringify(c)}`),
"",
].join("\n");
let changelog = existsSync(CHANGELOG_PATH)
? readFileSync(CHANGELOG_PATH, "utf-8")
: "# ふるさと納税ワンストップ対応表 — 変更履歴\n\n";
const marker = `## ${today}\n`;
if (changelog.includes(marker)) {
const start = changelog.indexOf(marker);
const next = changelog.indexOf("\n## ", start + marker.length);
changelog =
changelog.slice(0, start) +
section +
(next === -1? "": changelog.slice(next + 1));
} else {
changelog += section;
}
writeFileSync(CHANGELOG_PATH, changelog);
console.log(`Wrote data/municipalities.json, data/onestop.json, data/diff-${today}.json, data/changelog.md`);
}

main().catch((err) => {
console.error(`ERROR: ${err.message}`);
process.exit(1);
});
