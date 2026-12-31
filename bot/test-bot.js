/* Bot tests: mock KV + Telegram/apiton fetch, exercise worker directly.
   Run: node bot/test-bot.js */
import worker, { _test } from "./worker.js";
import crypto from "crypto";

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log("PASS —", name); }
  else { fail++; console.log("FAIL —", name); } }

function mockKV() {
  const store = new Map();
  return { store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, String(v)); },
    async delete(k) { store.delete(k); },
    async list({ prefix }) {
      return { keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) };
    } };
}
/* Telegram sends recorded; apiton behaviour switchable per test. */
const sent = [];
let apitonItems = [], apitonFails = false;
let usernameItems = {}, usernameFails = 0; /* name -> response; fails = first N calls 503 */
const usernameCalls = [];
global.fetch = async (url, opts) => {
  if (String(url).includes("v2.Nft/Username")) {
    const name = JSON.parse(opts.body).username;
    usernameCalls.push(name);
    if (usernameFails > 0) { usernameFails--;
      return { ok: false, status: 503, json: async () => ({}) }; }
    return { ok: true, status: 200,
      json: async () => usernameItems[name] || { status: "available" } };
  }
  if (String(url).includes("app.apiton.org")) {
    if (apitonFails) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ items: apitonItems }) };
  }
  const body = JSON.parse(opts.body);
  sent.push({ url: String(url), body });
  if (String(url).includes("createInvoiceLink"))
    return { ok: true, json: async () => ({ ok: true, result: "https://t.me/invoice/test" }) };
  return { ok: true, json: async () => ({ ok: true, result: true }) };
};
const alerts = () => sent.filter(s => s.url.includes("sendMessage"));
function env(kv) {
  return { BOT_TOKEN: "test-token", SETUP_KEY: "setup", WEBHOOK_SECRET: "hook",
    RADAR_KV: kv };
}
function initData(user) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: "AAEtest", user: JSON.stringify(user) });
  const check = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => k + "=" + v).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update("test-token").digest();
  const hash = crypto.createHmac("sha256", secret).update(check).digest("hex");
  params.set("hash", hash);
  return params.toString();
}
const req = (path, body, headers) => new Request("https://worker.test" + path, {
  method: body ? "POST" : "GET",
  headers: Object.assign({ "content-type": "application/json" }, headers || {}),
  body: body ? JSON.stringify(body) : undefined });
const W = (over) => Object.assign({ id: "w1", keyword: "crypto", mode: "contains",
  minLen: 0, maxLen: 0, maxTon: 0, similar: false, createdAt: 0 }, over || {});
const item = (name, over) => Object.assign({ name, status: "sale", price: 10,
  auction_end: null, changed_at: null }, over || {});
const NOW = Date.now();

/* ---- matching modes ---- */
{
  ok("contains matches inside name",
    _test.matchesWatch(W(), item("mycryptohub"))?.matchType === "exact");
  ok("contains rejects absent keyword",
    _test.matchesWatch(W(), item("goldhub")) === null);
  ok("starts matches prefix only",
    _test.matchesWatch(W({ mode: "starts" }), item("cryptohub")) &&
    !_test.matchesWatch(W({ mode: "starts" }), item("mycrypto")));
  ok("ends matches suffix only",
    _test.matchesWatch(W({ mode: "ends" }), item("mycrypto")) &&
    !_test.matchesWatch(W({ mode: "ends" }), item("cryptohub")));
  ok("exact matches whole name only",
    _test.matchesWatch(W({ mode: "exact" }), item("crypto")) &&
    !_test.matchesWatch(W({ mode: "exact" }), item("cryptos")));
  ok("normalizes @ and case on both sides",
    _test.matchesWatch(W({ keyword: "@Crypto" }), item("@CRYPTOHUB"))?.matchType === "exact");
}

/* ---- similar matching ---- */
{
  ok("edit distance basics",
    _test.editDistance("crypto", "crypto") === 0 &&
    _test.editDistance("cryptp", "crypto") === 1 &&
    _test.editDistance("cryto", "crypto") === 1 &&
    _test.editDistance("gold", "crypto") > 2);
  const sim = W({ mode: "exact", similar: true });
  ok("similar: edit distance <=2 labelled similar",
    _test.matchesWatch(sim, item("cryptp"))?.matchType === "similar");
  ok("similar: digits/underscores stripped contains keyword",
    _test.matchesWatch(sim, item("crypto_99"))?.matchType === "similar" &&
    _test.matchesWatch(sim, item("x_crypto_x"))?.matchType === "similar");
  ok("similar off: near-miss does not match",
    _test.matchesWatch(W({ mode: "exact" }), item("cryptp")) === null &&
    _test.matchesWatch(W({ mode: "exact" }), item("crypto_99")) === null);
  ok("similar far name still rejected",
    _test.matchesWatch(sim, item("goldvault")) === null);
  ok("direct match labelled exact even with similar on",
    _test.matchesWatch(W({ similar: true }), item("cryptohub"))?.matchType === "exact");
}

/* ---- length / price filters ---- */
{
  ok("minLen/maxLen filter",
    !_test.matchesWatch(W({ minLen: 8 }), item("crypto")) &&
    _test.matchesWatch(W({ minLen: 8 }), item("cryptohub")) &&
    !_test.matchesWatch(W({ maxLen: 6 }), item("cryptohub")) &&
    _test.matchesWatch(W({ maxLen: 6 }), item("crypto")));
  ok("maxTon filter, 0 = any price",
    _test.matchesWatch(W({ maxTon: 50 }), item("crypto", { price: 50 })) &&
    !_test.matchesWatch(W({ maxTon: 50 }), item("crypto", { price: 50.01 })) &&
    _test.matchesWatch(W({ maxTon: 0 }), item("crypto", { price: 99999 })));
  ok("filters still apply to similar matches",
    !_test.matchesWatch(W({ mode: "exact", similar: true, maxTon: 5 }),
      item("cryptp", { price: 10 })));
}

/* ---- watch command parsing ---- */
{
  const full = _test.parseWatchCommand("/watch crypto starts max 50 len 4-10 similar");
  ok("parse full /watch syntax", full.input.keyword === "crypto" &&
    full.input.mode === "starts" && full.input.maxTon === 50 &&
    full.input.minLen === 4 && full.input.maxLen === 10 && full.input.similar === true);
  const bare = _test.parseWatchCommand("/watch gold");
  ok("parse bare /watch defaults", bare.input.keyword === "gold" && !bare.input.mode);
  ok("parse rejects junk option", !!_test.parseWatchCommand("/watch gold banana").error);
  ok("parse rejects missing keyword", !!_test.parseWatchCommand("/watch").error);
  const v = _test.validateWatch(full.input, NOW);
  ok("validateWatch builds model", v.watch.keyword === "crypto" &&
    v.watch.mode === "starts" && v.watch.createdAt === NOW && !!v.watch.id);
  ok("validateWatch rejects bad keyword/mode/len",
    !!_test.validateWatch({ keyword: "a!" }).error &&
    !!_test.validateWatch({ keyword: "gold", mode: "near" }).error &&
    !!_test.validateWatch({ keyword: "gold", minLen: 9, maxLen: 4 }).error);
}

/* ---- commands + free limit ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 }, text: "/start" });
  ok("/start pitch + app button + plans", sent[0].body.text.includes("NameRadar") &&
    sent[0].body.text.includes("100⭐") &&
    sent[0].body.reply_markup.inline_keyboard[0][0].web_app.url.includes("name-radar"));
  sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 },
    text: "/watch crypto starts max 50 similar" });
  ok("/watch adds first free watch", sent[0].body.text.includes("Watching") &&
    (await _test.getUser(e, "7")).watches.length === 1);
  sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 }, text: "/watch gold" });
  ok("free limit blocks 2nd watch with upsell",
    sent[0].body.text.includes("Free plan includes 1 watch") &&
    (await _test.getUser(e, "7")).watches.length === 1);
  sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 }, text: "/mywatches" });
  ok("/mywatches lists + delete hint", sent[0].body.text.includes("crypto") &&
    sent[0].body.text.includes("/del 1"));
  sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 }, text: "/del 1" });
  ok("/del removes watch", sent[0].body.text.includes("Deleted") &&
    (await _test.getUser(e, "7")).watches.length === 0);
  sent.length = 0;
  await _test.handleMessage(e, { chat: { id: 7 }, from: { id: 7 }, text: "/pro" });
  const inv = sent.find(s => s.url.includes("sendInvoice"));
  ok("/pro sends 100 XTR Stars invoice", !!inv && inv.body.currency === "XTR" &&
    inv.body.prices[0].amount === 100 && inv.body.payload.startsWith("v1:7:pro:"));
}

/* ---- Mini App API ---- */
{
  const kv = mockKV(), e = env(kv);
  const ada = initData({ id: 42, first_name: "Ada" });
  let r = await worker.fetch(req("/api/state", { initData: ada }), e);
  let j = await r.json();
  ok("api/state fresh user", j.ok && j.pro === false && j.watches.length === 0 &&
    j.pendingCount === 0);
  r = await worker.fetch(req("/api/watch/add",
    { initData: ada, watch: { keyword: "crypto", mode: "starts", maxTon: 50 } }), e);
  j = await r.json();
  ok("api/watch/add ok", j.ok && j.watches.length === 1);
  r = await worker.fetch(req("/api/watch/add",
    { initData: ada, watch: { keyword: "gold" } }), e);
  j = await r.json();
  ok("api/watch/add free_limit error", r.status === 403 && j.error === "free_limit");
  const wid = (await _test.getUser(e, "42")).watches[0].id;
  r = await worker.fetch(req("/api/watch/delete", { initData: ada, id: wid }), e);
  j = await r.json();
  ok("api/watch/delete ok", j.ok && j.watches.length === 0);
  r = await worker.fetch(req("/api/pro/invoice", { initData: ada }), e);
  j = await r.json();
  ok("api/pro/invoice returns link", j.ok && j.link.includes("invoice"));
  r = await worker.fetch(req("/api/state", { initData: ada + "x" }), e);
  ok("tampered initData rejected", r.status === 401);
  r = await worker.fetch(req("/api/state", {}), e);
  ok("missing initData rejected", r.status === 401);
}

/* ---- feed: fetch, cache, stale on failure ---- */
{
  const kv = mockKV(), e = env(kv);
  apitonFails = false;
  apitonItems = [{ name: "crypto", status: "auction", price: 120.5,
    price_source: "chain", auction_end: 1893456000, changed_at: "2026-12-26T00:00:00Z",
    name_len: 6, nft_address: "EQtest" }];
  let j = await (await worker.fetch(req("/api/feed"), e)).json();
  ok("feed returns apiton items in spec shape, ISO timestamps", j.ok &&
    j.source === "apiton" && j.items.length === 1 &&
    j.items[0].name === "crypto" && j.items[0].price === 120.5 &&
    j.items[0].auction_end === new Date(1893456000000).toISOString() &&
    j.items[0].changed_at === "2026-12-26T00:00:00.000Z" &&
    Object.keys(j.items[0]).length === 5);
  ok("missing price stays null, never invented as 0",
    _test.normalizeItem({ name: "gold", status: "sale" }).price === null &&
    !_test.matchesWatch(W({ keyword: "gold", maxTon: 5 }),
      _test.normalizeItem({ name: "gold", status: "sale" })));
  apitonItems = [{ name: "gold", status: "sale", price: 5 }];
  j = await (await worker.fetch(req("/api/feed"), e)).json();
  ok("feed served from 120s KV cache", j.cached === true && j.items[0].name === "crypto");
  ok("feed carries fetchedAt + stale=false when fresh",
    !!j.fetchedAt && j.stale === false && j.endedHidden === 0);
  /* expire cache past stale threshold, apiton down -> SWR instant stale */
  const cache = JSON.parse(await kv.get("feed:cache"));
  cache.at = Date.now() - 43 * 3600000;
  await kv.put("feed:cache", JSON.stringify(cache));
  apitonFails = true;
  const t0 = Date.now();
  j = await (await worker.fetch(req("/api/feed"), e)).json();
  ok("feed serves stale cache instantly on apiton failure (SWR, no upstream wait)",
    j.items.length === 1 && j.stale === true && !!j.error &&
    !!j.fetchedAt && Date.now() - t0 < 2000);
  j = await (await worker.fetch(req("/api/feed?refresh=1"), e)).json();
  ok("forced refresh failure keeps stale cache + error",
    j.items.length === 1 && j.stale === true && /unavailable/.test(j.error || ""));
  ok("feed health recorded as delayed",
    _test.feedIsDelayed(await _test.getFeedHealth(e)) === true &&
    (await _test.feedDelayNote(e)).includes("Listing feed delayed"));
  /* ended auctions hidden, live kept */
  const cache2 = JSON.parse(await kv.get("feed:cache"));
  cache2.at = Date.now();
  cache2.items = [
    { name: "endedone", status: "auction", price: 5,
      auction_end: new Date(Date.now() - 3600000).toISOString(), changed_at: null },
    { name: "liveone", status: "auction", price: 7,
      auction_end: new Date(Date.now() + 3600000).toISOString(), changed_at: null }];
  await kv.put("feed:cache", JSON.stringify(cache2));
  j = await (await worker.fetch(req("/api/feed"), e)).json();
  ok("ended auctions hidden from feed, counted honestly",
    j.items.length === 1 && j.items[0].name === "liveone" && j.endedHidden === 1);
  const e2 = env(mockKV());
  j = await (await worker.fetch(req("/api/feed"), e2)).json();
  ok("feed empty + error when no cache and apiton down",
    j.ok === false && j.items.length === 0 && !!j.error);
  apitonFails = false; apitonItems = [];
}

/* ---- poll: pro instant + dedupe ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "100", { watches: [W()], proUntil: NOW + 86400000,
    seen: {}, pending: [] });
  const items = [item("cryptohub", { price: 42 }),
    item("goldvault", { price: 9 })];
  let stats = await _test.runPoll(e, { now: NOW, items });
  ok("pro alert sent instantly on poll", stats.alerts === 1 && alerts().length === 1 &&
    alerts()[0].body.text.includes("@cryptohub") &&
    alerts()[0].body.text.includes("42 TON") &&
    alerts()[0].body.text.includes("https://fragment.com/username/cryptohub") &&
    alerts()[0].body.text.includes("contains “crypto”"));
  stats = await _test.runPoll(e, { now: NOW + 600000, items });
  ok("second poll dedupes, no re-alert", stats.alerts === 0 && alerts().length === 1);
}

/* ---- poll: price drop ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "101", { watches: [W()], proUntil: NOW + 86400000,
    seen: { cryptohub: { price: 100, events: ["new_match"], lastAlertAt: NOW } },
    pending: [] });
  let stats = await _test.runPoll(e, { now: NOW,
    items: [item("cryptohub", { price: 95 })] });
  ok("5% drop does not alert", stats.alerts === 0);
  stats = await _test.runPoll(e, { now: NOW + 600000,
    items: [item("cryptohub", { price: 89 })] });
  ok(">=10% drop alerts with was-price", stats.alerts === 1 &&
    alerts().at(-1).body.text.includes("Price drop") &&
    alerts().at(-1).body.text.includes("was 100 TON"));
  stats = await _test.runPoll(e, { now: NOW + 1200000,
    items: [item("cryptohub", { price: 85 })] });
  ok("small further drop from new alerted price does not alert", stats.alerts === 0);
  stats = await _test.runPoll(e, { now: NOW + 1800000,
    items: [item("cryptohub", { price: 80 })] });
  ok("another >=10% from last alerted price alerts again", stats.alerts === 1);
}

/* ---- poll: ending soon, once ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "102", { watches: [W()], proUntil: NOW + 86400000,
    seen: { cryptohub: { price: 10, events: ["new_match"], lastAlertAt: NOW } },
    pending: [] });
  const ending = item("cryptohub", { status: "auction", price: 10,
    auction_end: Math.floor((NOW + 3600000) / 1000) }); /* unix seconds */
  let stats = await _test.runPoll(e, { now: NOW, items: [ending] });
  ok("ending within 2h alerts with countdown", stats.alerts === 1 &&
    alerts().at(-1).body.text.includes("Ending soon") &&
    alerts().at(-1).body.text.includes("Ends in 1h"));
  stats = await _test.runPoll(e, { now: NOW + 600000, items: [ending] });
  ok("ending_soon fires only once", stats.alerts === 0);
  const far = item("cryptoking", { status: "auction", price: 10,
    auction_end: NOW + 5 * 3600000 }); /* ms, 5h out: new match only */
  stats = await _test.runPoll(e, { now: NOW, items: [far] });
  ok("auction >2h out is new_match without ending_soon", stats.alerts === 1 &&
    alerts().at(-1).body.text.includes("New match") &&
    !alerts().at(-1).body.text.includes("Ending soon"));
}

/* ---- poll: free delayed queue vs pro instant ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "103", { watches: [W()], proUntil: 0, seen: {}, pending: [] });
  const items = [item("cryptohub", { price: 42 })];
  let stats = await _test.runPoll(e, { now: NOW, items });
  const u = await _test.getUser(e, "103");
  ok("free alert held in queue, not sent", stats.queued === 1 && alerts().length === 0 &&
    u.pending.length === 1 &&
    u.pending[0].deliverAt === NOW + _test.FREE_DELAY_MS &&
    u.pending[0].text.includes("Delayed alert"));
  stats = await _test.runPoll(e, { now: NOW + _test.FREE_DELAY_MS - 1, items });
  ok("free alert not delivered before 6h", stats.delivered === 0 && alerts().length === 0);
  stats = await _test.runPoll(e, { now: NOW + _test.FREE_DELAY_MS, items });
  ok("free alert delivered by cron when due, labelled delayed",
    stats.delivered === 1 && alerts().length === 1 &&
    alerts()[0].body.text.includes("Delayed alert") &&
    (await _test.getUser(e, "103")).pending.length === 0);
}

/* ---- poll: alert cap + summary ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "104", { watches: [W({ keyword: "a" })],
    proUntil: NOW + 86400000, seen: {}, pending: [] });
  const items = Array.from({ length: 15 }, (_, i) => item("alpha" + i, { price: 1 }));
  const stats = await _test.runPoll(e, { now: NOW, items });
  ok("alerts capped at 10 + summary line", stats.alerts === 11 && stats.capped === 5 &&
    alerts().at(-1).body.text.includes("+5 more matches"));
  const again = await _test.runPoll(e, { now: NOW + 600000, items });
  ok("capped matches are seen, not re-alerted", again.alerts === 0);
}

/* ---- poll: apiton failure still delivers due queue ---- */
{
  const kv = mockKV(), e = env(kv); sent.length = 0;
  await _test.putUser(e, "105", { watches: [W()], proUntil: 0, seen: {},
    pending: [{ deliverAt: NOW - 1, text: "held alert" }] });
  apitonFails = true;
  const stats = await _test.runPoll(e, { now: NOW });
  apitonFails = false;
  ok("apiton failure: due queue still delivered, error reported",
    stats.delivered === 1 && !!stats.error && alerts().length === 1);
}

/* ---- Pro grant: stacking, dedupe, payment flow ---- */
{
  const kv = mockKV(), e = env(kv);
  const g1 = await _test.grantPro(e, "200", "charge1", NOW);
  ok("pro grant +30d", g1.granted &&
    g1.proUntil === NOW + 30 * 86400000);
  const g2 = await _test.grantPro(e, "200", "charge2", NOW + 1000);
  ok("pro grant stacks on remaining time", g2.granted &&
    g2.proUntil === NOW + 60 * 86400000);
  const g3 = await _test.grantPro(e, "200", "charge2", NOW + 2000);
  ok("same charge replay deduped", !g3.granted &&
    g3.proUntil === NOW + 60 * 86400000);
  /* pre_checkout + successful_payment through handleUpdate */
  sent.length = 0;
  await _test.handleUpdate(e, { pre_checkout_query: { id: "q1",
    invoice_payload: "v1:201:pro:abc", currency: "XTR", total_amount: 100 } });
  ok("pre_checkout accepts valid Pro invoice",
    sent.at(-1).body.ok === true);
  await _test.handleUpdate(e, { pre_checkout_query: { id: "q2",
    invoice_payload: "v1:201:pro:abc", currency: "XTR", total_amount: 50 } });
  ok("pre_checkout rejects wrong amount", sent.at(-1).body.ok === false);
  sent.length = 0;
  await _test.handleUpdate(e, { message: { chat: { id: 201 }, from: { id: 201 },
    successful_payment: { invoice_payload: "v1:201:pro:abc", currency: "XTR",
      total_amount: 100, telegram_payment_charge_id: "chargeX" } } });
  const u = await _test.getUser(e, "201");
  ok("successful_payment grants Pro + confirms",
    u.proUntil > Date.now() + 29 * 86400000 &&
    alerts().some(s => s.body.text.includes("Pro active")));
  /* pro user can hold many watches */
  const many = await _test.addWatch(e, "201", { keyword: "gold" });
  const many2 = await _test.addWatch(e, "201", { keyword: "silver" });
  ok("pro user exceeds free watch limit", many.ok && many2.ok);
}

/* ---- exact-watch fallback during catalog outage ---- */
{
  ok("normalizeUsernameItem auction uses last bid + end",
    (() => { const i = _test.normalizeUsernameItem("goldname",
      { status: "auction", address: "EQx",
        auction: { end_time: "2027-01-01T00:00:00Z",
          last_bid: { amount: 55, time: "2026-12-31T00:00:00Z" },
          next_min_bid: 60 } });
      return i.price === 55 && i.status === "auction" &&
        i.auction_end === "2027-01-01T00:00:00Z"; })());
  ok("normalizeUsernameItem sale / jetton / unlisted",
    _test.normalizeUsernameItem("goldname",
      { status: "sale", sale: { price: 7.5 } }).price === 7.5 &&
    _test.normalizeUsernameItem("goldname",
      { status: "sale", sale: { price: 100, currency: "USD₮" } }).price === null &&
    _test.normalizeUsernameItem("goldname", { status: "available" }) === null &&
    _test.normalizeUsernameItem("goldname", { status: "unavailable" }) === null);

  const kv = mockKV(), e = env(kv); sent.length = 0; usernameCalls.length = 0;
  await _test.putUser(e, "300", { proUntil: NOW + 86400000, seen: {}, pending: [],
    watches: [W({ id: "a", keyword: "goldname", mode: "exact" }),
              W({ id: "b", keyword: "crypto", mode: "contains" })] });
  usernameItems = { goldname: { status: "sale", sale: { price: 33 } } };
  apitonFails = true; usernameFails = 1; /* first attempt 503 -> retry succeeds */
  let stats = await _test.runPoll(e, { now: NOW, gapMs: 0 });
  ok("catalog down: exact watch checked directly (retry), alert sent",
    stats.alerts === 1 && stats.fallback.checked === 1 &&
    stats.fallback.attempts === 2 && usernameCalls.join() === "goldname,goldname" &&
    alerts()[0].body.text.includes("@goldname") &&
    alerts()[0].body.text.includes("33 TON") &&
    alerts()[0].body.text.includes("checked directly"));
  ok("contains watch not fallback-checked, no invented alert",
    !usernameCalls.includes("crypto") && alerts().length === 1);
  stats = await _test.runPoll(e, { now: NOW + 600000, gapMs: 0 });
  ok("fallback dedupes like catalog", stats.alerts === 0);
  const note = await _test.feedDelayNote(e);
  ok("bot note: exact still checked, keyword waits",
    note.includes("Exact-name watches are still checked directly") &&
    note.includes("similar-name watches wait"));
  apitonFails = false; usernameItems = {};

  /* cap + rotation + budget */
  const kv2 = mockKV(), e2 = env(kv2); usernameCalls.length = 0;
  const watches = Array.from({ length: 15 }, (_, i) =>
    W({ id: "w" + i, keyword: "name" + String(i).padStart(2, "0"), mode: "exact" }));
  await _test.putUser(e2, "301", { proUntil: NOW + 86400000, seen: {},
    pending: [], watches });
  apitonFails = true;
  stats = await _test.runPoll(e2, { now: NOW, gapMs: 0 });
  const firstBatch = usernameCalls.slice();
  ok("fallback capped per run", firstBatch.length === 12 &&
    stats.fallback.skipped === 3);
  usernameCalls.length = 0;
  await _test.runPoll(e2, { now: NOW + 600000, gapMs: 0 });
  ok("fallback cursor rotates to unchecked names",
    usernameCalls.includes("name12") && usernameCalls.includes("name14"));
  apitonFails = false;
  const fb = await _test.runExactFallback(e2,
    [{ uid: "301", user: await _test.getUser(e2, "301") }],
    { now: NOW, gapMs: 0, budget: 1 });
  ok("daily budget stops attempts honestly",
    fb.attempts <= 1 && fb.budgetExhausted === true);
}

/* ---- health + setup guard ---- */
{
  const e = env(mockKV());
  const r = await worker.fetch(req("/"), e);
  ok("GET / health mentions apiton source",
    (await r.text()).includes("apiton"));
  const r2 = await worker.fetch(req("/setup?key=wrong"), e);
  ok("/setup rejects wrong key", r2.status === 403);
  sent.length = 0;
  const r3 = await worker.fetch(req("/setup?key=setup"), e);
  ok("/setup sets webhook + commands", r3.status === 200 &&
    sent.some(s => s.url.includes("setWebhook")) &&
    sent.some(s => s.url.includes("setMyCommands")));
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
