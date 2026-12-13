// furusato-onestop-api — Cloudflare Workers style handler (prototype, no deploy).
// Data is imported from ./data/onestop.json at build/deploy time.
// No external fetch happens at runtime.
//
// GET /onestop?city_code=xxxxx&site=rakuten
//   -> 200 { city_code, municipality, candidates, source_url, checked_at,
//            effective_from, effective_to, status, disclaimer }
//   -> 400 when city_code is missing
//   -> 404 { candidates: [], note: "未登録" } when the city/site pair is unknown
//   -> 404 { candidates: [], note: "終了", effective_to } when the entry's
//      effective_to has passed (the entry stays in the data file as history)
// site is optional: without it, all known entries for the city are returned,
// including ended ones (marked status: "ended").

import ONESTOP from "./data/onestop.json" with { type: "json" };

const DISCLAIMER = "最終確認は自治体の案内で";

const SITE_ALIASES = {
  rakuten: "rakuten",
  "楽天": "rakuten",
  satofull: "satofull",
  "さとふる": "satofull",
  yahoo: "yahoo",
  "yahoo!": "yahoo",
  mymegaphone: "mymegaphone",
  "マイメガホン": "mymegaphone",
};

function normalizeSite(site) {
  if (!site) return null;
  const key = site.trim().toLowerCase();
  return SITE_ALIASES[key] || key;
}

function entryView(row) {
  return {
    donation_site: row.donation_site,
    candidates: row.candidates,
    source_url: row.source_url,
    checked_at: row.checked_at,
    effective_from: row.effective_from ?? row.checked_at ?? null,
    effective_to: row.effective_to ?? null,
    status: row.status ?? "active",
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/onestop") {
      return json({ error: "not_found", note: "GET /onestop?city_code=xxxxx&site=rakuten を使ってください" }, 404);
    }

    const cityCode = (url.searchParams.get("city_code") || "").trim();
    if (!cityCode) {
      return json({ error: "bad_request", note: "city_code が必要です（JIS 5桁）" }, 400);
    }

    const site = normalizeSite(url.searchParams.get("site"));
    const byCity = ONESTOP.filter((row) => row.city_code === cityCode);

    if (byCity.length === 0) {
      return json({ city_code: cityCode, candidates: [], note: "未登録" }, 404);
    }

    // No site given: return every known entry for this city,
    // including ended ones (marked status: "ended").
    if (!site) {
      return json({
        city_code: cityCode,
        prefecture: byCity[0].prefecture,
        municipality: byCity[0].municipality,
        entries: byCity.map((row) => ({
          ...entryView(row),
          confidence: row.confidence,
        })),
        disclaimer: DISCLAIMER,
      });
    }

    const row = byCity.find((r) => r.donation_site === site);
    if (!row) {
      return json({
        city_code: cityCode,
        municipality: byCity[0].municipality,
        candidates: [],
        note: "未登録",
        available_sites: byCity.map((r) => r.donation_site),
      }, 404);
    }

    // An ended entry is history, not a candidate.
    if (row.status === "ended") {
      return json({
        city_code: row.city_code,
        municipality: row.municipality,
        donation_site: row.donation_site,
        candidates: [],
        note: "終了",
        effective_from: row.effective_from ?? row.checked_at ?? null,
        effective_to: row.effective_to ?? null,
        source_url: row.source_url,
        checked_at: row.checked_at,
        disclaimer: DISCLAIMER,
      }, 404);
    }

    return json({
      city_code: row.city_code,
      prefecture: row.prefecture,
      municipality: row.municipality,
      donation_site: row.donation_site,
      candidates: row.candidates,
      source_url: row.source_url,
      checked_at: row.checked_at,
      effective_from: row.effective_from ?? row.checked_at ?? null,
      effective_to: row.effective_to ?? null,
      status: row.status ?? "active",
      confidence: row.confidence,
      notes: row.notes,
      disclaimer: DISCLAIMER,
    });
  },
};
