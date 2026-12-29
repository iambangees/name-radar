/* NameRadar browser test — puppeteer (same pattern as velora).
   The /api/feed response is a MOCKED TEST FIXTURE (invented names) served
   via request interception — never real listings, never shown to users. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const puppeteer = require("/home/hatch/workspace/demo-video/node_modules/puppeteer");

const root = path.join(__dirname, "site");
const mime = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png",
  ".webmanifest": "application/manifest+json" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  fs.readFile(path.join(root, p), (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": mime[path.extname(p)] || "text/plain" });
    res.end(data);
  });
});

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log("ok -", m); } else { fail++; console.error("FAIL:", m); } }

/* TEST FIXTURE ONLY — invented names for exercising the UI. */
const now = Date.now();
const FIXTURE = {
  fetchedAt: new Date(now - 4 * 60000).toISOString(),
  items: [
    { name: "testfixture_alpha", status: "auction", price: 125.5,
      auction_end: new Date(now + 5 * 3600000).toISOString(),
      changed_at: new Date(now - 20 * 60000).toISOString() },
    { name: "fixturebeta", status: "sale", price: 40,
      auction_end: null, changed_at: new Date(now - 2 * 3600000).toISOString() },
    { name: "fixturegamma", status: "auction", price: null,
      auction_end: new Date(now + 26 * 3600000).toISOString(),
      changed_at: new Date(now - 50 * 60000).toISOString() }
  ]
};

async function intercept(page, feedHandler) {
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("telegram.org")) {
      return req.respond({ status: 200, contentType: "text/javascript", body: "" });
    }
    if (url.includes("/api/feed")) return feedHandler(req);
    if (url.includes("/api/")) {
      return req.respond({ status: 200, contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
    }
    req.continue();
  });
}

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setViewport({ width: 420, height: 900 });
  await intercept(page, req => req.respond({
    status: 200, contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(FIXTURE)
  }));
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".feed-item", { timeout: 8000 });

  ok(await page.$eval(".brand-text", el => el.textContent.includes("NameRadar")), "brand renders");
  ok((await page.$$(".feed-item")).length === 3, "feed renders 3 fixture items");
  const badges = await page.$$eval(".badge", els => els.map(e => e.textContent.trim()));
  ok(badges.filter(b => b.includes("Auction")).length === 2 &&
     badges.filter(b => b.includes("For sale")).length === 1, "status badges: " + badges.join("/"));
  const feedText = await page.$eval("#feedList", el => el.innerText);
  ok(feedText.includes("125.5 TON") && feedText.includes("Price unknown"), "prices formatted incl. unknown");
  ok(/h \d+m left/.test(feedText), "auction countdown shown");
  const href = await page.$eval(".feed-item", el => el.href);
  ok(href.startsWith("https://fragment.com/username/"), "fragment link: " + href);
  ok(await page.$eval("#feedStatus", el => el.textContent.includes("checked every ~10 min")), "honest check cadence in status");
  ok(await page.evaluate(() => document.body.innerText.includes("verify on Fragment before bidding")),
    "verify-before-bidding note present");

  /* filter + search */
  await page.evaluate(() => document.querySelector('[data-filter="sale"]').click());
  ok((await page.$$(".feed-item")).length === 1, "sale filter narrows feed");
  await page.evaluate(() => document.querySelector('[data-filter="all"]').click());
  await page.type("#feedSearch", "gamma");
  ok((await page.$$(".feed-item")).length === 1, "search narrows feed");
  await page.evaluate(() => {
    const i = document.getElementById("feedSearch");
    i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true }));
  });

  /* watch builder preview (fixture names) */
  await page.type("#kwInput", "fixture");
  ok(await page.$eval("#previewHead", el => el.textContent.includes("3 matches")), "preview counts matches");
  await page.evaluate(() => {
    const i = document.getElementById("maxTon");
    i.value = "50"; i.dispatchEvent(new Event("input", { bubbles: true }));
  });
  ok(await page.$eval("#previewHead", el => el.textContent.includes("1 match")),
    "preview respects max TON + unknown price");
  await page.evaluate(() => {
    const i = document.getElementById("maxTon");
    i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true }));
  });

  /* outside Telegram: local watch add/list/delete */
  ok(await page.$eval("#builderNoteText", el => el.textContent.includes("outside Telegram")),
    "outside-Telegram note shown");
  await page.click("#addWatchBtn");
  await page.waitForSelector(".watch-item", { timeout: 4000 });
  ok(await page.$eval(".watch-kw", el => el.textContent.includes("fixture")), "local watch added + listed");
  ok(await page.$eval(".watch-hit", el => el.textContent.includes("3 matches")), "watch shows live hit count");
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem("nameradar.watches.v1")).length === 1),
    "watch persisted to localStorage");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(".watch-item", { timeout: 8000 });
  ok(true, "watch survives reload");
  await page.evaluate(() => document.querySelector("[data-del]").click());
  ok((await page.$$(".watch-item")).length === 0, "watch deleted");

  /* plans + upgrade outside Telegram */
  const plans = await page.$eval("#plans", el => el.innerText);
  ok(plans.includes("1 watch") && plans.includes("6 hours"), "free plan terms");
  ok(plans.includes("100 Stars") && plans.includes("50 watches") && plans.includes("next check"),
    "pro plan terms");
  await page.click("#upgradeBtn");
  ok(await page.$eval("#toast", el => el.textContent.includes("inside Telegram")),
    "upgrade outside Telegram explains Stars-in-bot");
  ok(await page.evaluate(() => document.body.innerText.includes("More projects by Bangees")),
    "hub footer link present");

  const emoji = await page.evaluate(() =>
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(document.body.innerText));
  ok(!emoji, "zero emoji in rendered DOM");
  const svgCount = await page.evaluate(() => document.querySelectorAll("svg").length);
  ok(svgCount >= 20, "custom SVG icons throughout: " + svgCount);

  /* 360px */
  await page.setViewport({ width: 360, height: 800 });
  await new Promise(r => setTimeout(r, 300));
  ok(!(await page.evaluate(() => document.documentElement.scrollWidth > 361)),
    "360px no horizontal overflow");
  await page.setViewport({ width: 420, height: 900 });
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = "auto";
    window.scrollTo(0, 0);
    document.getElementById("toast").className = "toast"; });
  await new Promise(r => setTimeout(r, 600));
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-home.png") });

  /* API down: honest error state, no fake listings (fresh page, both bases 500) */
  const page2 = await browser.newPage();
  await page2.evaluateOnNewDocument(() => {
    try { localStorage.removeItem("nameradar.feed.v1"); } catch (e) {}
  });
  await page2.setViewport({ width: 420, height: 900 });
  await intercept(page2, req => req.respond({
    status: 500, contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" }, body: '{"error":"down"}'
  }));
  await page2.goto(url, { waitUntil: "networkidle0" });
  await page2.waitForSelector("#feedRetry", { timeout: 8000 });
  ok(await page2.$eval("#feedList", el =>
    el.innerText.includes("could not reach the feed") && !el.querySelector(".feed-item")),
    "API-down shows honest error, zero listings");
  await page2.close();

  /* stale feed: banner + last-updated + ended marked, never shown as current */
  const page3 = await browser.newPage();
  await page3.setViewport({ width: 420, height: 900 });
  await page3.evaluateOnNewDocument(() => {
    try { localStorage.removeItem("nameradar.feed.v1"); } catch (e) {}
  });
  const staleFixture = {
    ok: true, stale: true, endedHidden: 2,
    fetchedAt: new Date(Date.now() - 43 * 3600000).toISOString(),
    error: "Listing feed unavailable (apiton HTTP 522)",
    items: [
      { name: "stalefixture_live", status: "sale", price: 10,
        auction_end: null, changed_at: new Date(Date.now() - 43 * 3600000).toISOString() },
      { name: "stalefixture_ended", status: "auction", price: 5,
        auction_end: new Date(Date.now() - 3600000).toISOString(),
        changed_at: new Date(Date.now() - 43 * 3600000).toISOString() }
    ]
  };
  await intercept(page3, req => req.respond({
    status: 200, contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(staleFixture)
  }));
  await page3.goto(url, { waitUntil: "networkidle0" });
  await page3.waitForSelector(".feed-item", { timeout: 8000 });
  ok(await page3.$eval("#feedBanner", el =>
    el.classList.contains("on") && el.innerText.includes("Feed delayed") &&
    el.innerText.includes("last known listings")), "stale banner with last-known wording");
  ok(await page3.$eval("#feedStatus", el =>
    el.textContent.includes("feed delayed") &&
    !el.textContent.includes("checked every ~10 min") &&
    el.textContent.includes("2 ended auction(s) hidden")),
    "stale status honest, no cadence claim, ended count shown");
  ok(await page3.$$eval(".badge", els =>
    els.some(e => e.textContent.includes("Ended"))), "ended auction marked Ended");
  await page3.close();

  ok(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join("; ") : ""));
  await browser.close(); server.close();
  console.log(`\n${pass}/${pass + fail} browser tests passed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
