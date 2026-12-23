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
//
// Designated cities (政令指定都市) are stored at city level. A ward code
// (区コード) is resolved to its city code (市コード) as a fallback, so
// e.g. city_code=40132 (福岡市博多区) returns the 福岡市 (40130) entry.
// A direct ward-level entry, if one is ever added for a ward whose portal
// differs from the rest of the city, takes priority over the city fallback.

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

// [city code, first ward code, last ward code] for the 20 designated cities.
// Ward codes are JIS 5-digit; ranges may contain unused numbers (大阪市,
// 神戸市, 北九州市) or start above city+1 (浜松市), which is harmless here:
// a fallback only answers when a city-level entry actually exists.
const DESIGNATED_CITY_WARDS = [
  ["01100", 1101, 1110], // 札幌市
  ["04100", 4101, 4105], // 仙台市
  ["11100", 11101, 11110], // さいたま市
  ["12100", 12101, 12106], // 千葉市
  ["14100", 14101, 14118], // 横浜市
  ["14130", 14131, 14137], // 川崎市
  ["14150", 14151, 14153], // 相模原市
  ["15100", 15101, 15108], // 新潟市
  ["22100", 22101, 22103], // 静岡市
  ["22130", 22138, 22140], // 浜松市
  ["23100", 23101, 23116], // 名古屋市
  ["26100", 26101, 26111], // 京都市
  ["27100", 27102, 27128], // 大阪市
  ["27140", 27141, 27147], // 堺市
  ["28100", 28101, 28111], // 神戸市
  ["33100", 33101, 33104], // 岡山市
  ["34100", 34101, 34108], // 広島市
  ["40100", 40101, 40109], // 北九州市
  ["40130", 40131, 40137], // 福岡市
  ["43100", 43101, 43105], // 熊本市
];

function cityCodeForWard(code) {
  if (!/^\d{5}$/.test(code)) return null;
  const n = Number(code);
  for (const [cityCode, first, last] of DESIGNATED_CITY_WARDS) {
    if (n >= first && n <= last) return cityCode;
  }
  return null;
}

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
    // Direct match first (covers a future ward-level exception entry);
    // otherwise resolve a designated-city ward code to its city code.
    let byCity = ONESTOP.filter((row) => row.city_code === cityCode);
    let resolvedCode = cityCode;
    if (byCity.length === 0) {
      const parentCode = cityCodeForWard(cityCode);
      if (parentCode) {
        const byParent = ONESTOP.filter((row) => row.city_code === parentCode);
        if (byParent.length > 0) {
          byCity = byParent;
          resolvedCode = parentCode;
        }
      }
    }
    const viaWard = resolvedCode !== cityCode ? { requested_city_code: cityCode } : {};

    if (byCity.length === 0) {
      return json({ city_code: cityCode, candidates: [], note: "未登録" }, 404);
    }

    // No site given: return every known entry for this city,
    // including ended ones (marked status: "ended").
    if (!site) {
      return json({
        city_code: resolvedCode,
        ...viaWard,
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
        city_code: resolvedCode,
        ...viaWard,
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
      ...viaWard,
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
