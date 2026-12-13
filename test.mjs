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
  "/onestop?site=rakuten", // 400: missing city_code
  "/onestop?city_code=99999&site=rakuten", // 404: unknown city
  "/onestop?city_code=43364&site=yahoo", // 404: known city, unknown site
];

for (const path of cases) {
  const res = await worker.fetch(new Request(`http://localhost${path}`));
  console.log(`--- ${path} -> ${res.status}`);
  console.log(await res.text());
}
