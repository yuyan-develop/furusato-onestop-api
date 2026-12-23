// Local test for worker.js — no deploy, no network.
// Run: node test.mjs
import worker from "./worker.js";

const cases = [
  "/onestop?city_code=43364&site=rakuten", // 玉東町
  "/onestop?city_code=01609&site=rakuten", // えりも町 (unverified)
  "/onestop?city_code=22211&site=rakuten", // 磐田市
  "/onestop?city_code=22211&site=satofull", // 磐田市, さとふる
  "/onestop?city_code=10205&site=rakuten", // 太田市 (2 candidates)
  "/onestop?city_code=10205", // 太田市, site omitted
  "/onestop?city_code=40130&site=rakuten", // 福岡市 (designated city, city level)
  "/onestop?city_code=40132&site=rakuten", // 福岡市博多区 -> 福岡市 fallback
  "/onestop?city_code=23116&site=rakuten", // 名古屋市天白区 -> 名古屋市 fallback
  "/onestop?city_code=14151&site=rakuten", // 相模原市緑区 -> 相模原市 fallback
  "/onestop?site=rakuten", // 400: missing city_code
  "/onestop?city_code=99999&site=rakuten", // 404: unknown city
  "/onestop?city_code=43364&site=yahoo", // 404: known city, unknown site
];

for (const path of cases) {
  const res = await worker.fetch(new Request(`http://localhost${path}`));
  console.log(`--- ${path} -> ${res.status}`);
  console.log(await res.text());
}
