/* NameRadar bot — Cloudflare Worker. House pattern (EPL Banter/DataCheck).
   Telegram username Fragment auction tracker with keyword watches.
   Data source: apiton public API (on-chain indexer) — Fragment.com has no
   official API and blocks scrapers, so listings come from apiton at
   runtime and are labelled as such. No listing data is invented here.
   Secrets: BOT_TOKEN, SETUP_KEY, WEBHOOK_SECRET, optional APITON_KEY.
   KV binding: RADAR_KV.
   Plans: Free = 1 watch, alerts delayed 6h. Pro = 100 Stars/30d,
   up to 50 watches, alerts on next check (cron every 10 min). */
const APP_URL = "https://iambangees.github.io/name-radar/";
const PRO_STARS = 100, PRO_DAYS = 30;
const FREE_LIMIT = 1, PRO_LIMIT = 50;
const FREE_DELAY_MS = 6 * 3600000;
const ALERT_CAP = 10;              /* max alert messages per user per run */
const ENDING_SOON_MS = 2 * 3600000;
const PRICE_DROP_RATIO = 0.9;      /* alert at >=10% below last alerted price */
const FEED_CACHE_MS = 120000;
const FEED_STALE_MS = 20 * 60000;  /* 2 missed 10-min polls = delayed */
const APITON_TIMEOUT_MS = 6000;    /* never wait ~20s on a dead upstream */
const APITON_URL = "https://app.apiton.org/v2.Catalog/List";
const APITON_USERNAME_URL = "https://app.apiton.org/v2.Nft/Username";
/* Exact-watch fallback (catalog outage): check exact names one-by-one
   via the live single-item endpoint. Anonymous quota is 1 req/s and
   10k/month, so: sequential with >1s spacing, capped names per run
   (rotating cursor so every exact watch gets turns), one retry, and a
   hard daily attempt budget. Contains/starts/ends/similar watches
   cannot be checked this way and wait for the catalog — labelled so. */
const EXACT_FALLBACK_CAP = 12;         /* names per poll run */
const EXACT_FALLBACK_DAILY_BUDGET = 200; /* attempts/day, retries included */
const EXACT_FALLBACK_TIMEOUT_MS = 12000;
const EXACT_FALLBACK_GAP_MS = 1100;
const MODES = ["contains", "starts", "ends", "exact"];

function json(o, status) {
  return new Response(JSON.stringify(o), { status: status || 200, headers: {
    "content-type": "application/json", "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "Content-Type" } });
}
async function tg(env, method, body) {
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
function send(env, chatId, text, extra) {
  return tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: text }, extra || {}));
}
function appButton() {
  return { reply_markup: { inline_keyboard: [[{ text: "📡 Open NameRadar", web_app: { url: APP_URL } }]] } };
}
async function validateInitData(env, initData) {
  if (!initData || !env.BOT_TOKEN) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash"); if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => k + "=" + v).join("\n");
  const enc = new TextEncoder();
  const k1 = await crypto.subtle.importKey("raw", enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", k1, enc.encode(env.BOT_TOKEN));
  const k2 = await crypto.subtle.importKey("raw", secret,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k2, enc.encode(check));
  const hex = [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, "0")).join("");
  if (hex !== hash) return null;
  if (Date.now() / 1000 - parseInt(p.get("auth_date") || "0", 10) > 86400) return null;
  try { return JSON.parse(p.get("user") || "null"); } catch { return null; }
}

/* ---------- watches & matching ---------- */
function normalizeName(s) {
  return String(s == null ? "" : s).trim().toLowerCase().replace(/^@+/, "");
}
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 3; /* only <=2 matters; cap early */
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
/* Returns null, or { matchType: "exact"|"similar", why }.
   "exact" = the watch mode matched directly; "similar" = only the
   similar-name rule matched (edit distance <=2, or the name with
   digits/underscores stripped contains the keyword). */
function matchesWatch(watch, item) {
  if (!watch || !item) return null;
  const keyword = normalizeName(watch.keyword);
  const name = normalizeName(item.name);
  if (!keyword || !name) return null;
  const len = name.length;
  if (watch.minLen > 0 && len < watch.minLen) return null;
  if (watch.maxLen > 0 && len > watch.maxLen) return null;
  const price = item.price == null ? NaN : Number(item.price);
  if (watch.maxTon > 0 && !(price <= watch.maxTon)) return null;
  const mode = MODES.includes(watch.mode) ? watch.mode : "contains";
  const direct =
    mode === "contains" ? name.includes(keyword) :
    mode === "starts" ? name.startsWith(keyword) :
    mode === "ends" ? name.endsWith(keyword) :
    name === keyword;
  if (direct) {
    const why = mode === "contains" ? "contains “" + keyword + "”" :
      mode === "starts" ? "starts with “" + keyword + "”" :
      mode === "ends" ? "ends with “" + keyword + "”" :
      "exactly “" + keyword + "”";
    return { matchType: "exact", why };
  }
  if (watch.similar) {
    const stripped = name.replace(/[0-9_]/g, "");
    if (stripped && stripped.includes(keyword))
      return { matchType: "similar",
        why: "similar to “" + keyword + "” (same name without digits/underscores)" };
    if (editDistance(name, keyword) <= 2)
      return { matchType: "similar", why: "similar spelling to “" + keyword + "”" };
  }
  return null;
}
function validateWatch(input, now) {
  input = input || {};
  const keyword = normalizeName(input.keyword);
  if (!/^[a-z0-9_]{2,32}$/.test(keyword))
    return { error: "Keyword must be 2–32 characters: letters, digits or underscore." };
  const mode = input.mode == null || input.mode === "" ? "contains" : String(input.mode).toLowerCase();
  if (!MODES.includes(mode))
    return { error: "Mode must be one of: " + MODES.join(", ") + "." };
  const minLen = input.minLen == null || input.minLen === "" ? 0 : Number(input.minLen);
  const maxLen = input.maxLen == null || input.maxLen === "" ? 0 : Number(input.maxLen);
  if (!Number.isInteger(minLen) || minLen < 0 || minLen > 32 ||
      !Number.isInteger(maxLen) || maxLen < 0 || maxLen > 32)
    return { error: "Length limits must be whole numbers 0–32 (0 = any)." };
  if (minLen > 0 && maxLen > 0 && minLen > maxLen)
    return { error: "Minimum length cannot be more than maximum length." };
  const maxTon = input.maxTon == null || input.maxTon === "" ? 0 : Number(input.maxTon);
  if (!Number.isFinite(maxTon) || maxTon < 0)
    return { error: "Max price must be a number of TON (0 = any price)." };
  const t = now || Date.now();
  return { watch: {
    id: "w" + t.toString(36) + Math.random().toString(36).slice(2, 8),
    keyword, mode, minLen, maxLen, maxTon,
    similar: !!input.similar, createdAt: t } };
}
/* /watch <keyword> [contains|starts|ends|exact] [max <ton>] [len <min>-<max>] [similar] */
function parseWatchCommand(text) {
  const tokens = String(text || "").trim().split(/\s+/).slice(1).filter(Boolean);
  if (!tokens.length)
    return { error: "Usage: /watch <keyword> [contains|starts|ends|exact] [max <ton>] [len <min>-<max>] [similar]\nExample: /watch crypto starts max 50 len 4-10 similar" };
  const input = { keyword: tokens[0] };
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i].toLowerCase();
    if (MODES.includes(tok)) input.mode = tok;
    else if (tok === "similar") input.similar = true;
    else if (tok === "max") {
      if (tokens[i + 1] == null) return { error: "max needs a TON amount, e.g. max 50" };
      input.maxTon = Number(tokens[++i]);
    } else if (tok.startsWith("max=")) input.maxTon = Number(tok.slice(4));
    else if (tok === "len") {
      if (tokens[i + 1] == null) return { error: "len needs a range, e.g. len 4-10" };
      const m = tokens[++i].match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
      if (!m) return { error: "len format: len 4-10" };
      input.minLen = Number(m[1]);
      input.maxLen = m[2] == null ? Number(m[1]) : Number(m[2]);
    } else if (tok.startsWith("len=")) {
      const m = tok.slice(4).match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
      if (!m) return { error: "len format: len=4-10" };
      input.minLen = Number(m[1]);
      input.maxLen = m[2] == null ? Number(m[1]) : Number(m[2]);
    } else return { error: "I don't understand “" + tokens[i] + "”.\nUsage: /watch <keyword> [contains|starts|ends|exact] [max <ton>] [len <min>-<max>] [similar]" };
  }
  return { input };
}
function describeWatch(w) {
  const bits = [w.mode + " “" + w.keyword + "”"];
  if (w.maxTon > 0) bits.push("max " + fmtTon(w.maxTon) + " TON");
  if (w.minLen > 0 || w.maxLen > 0)
    bits.push("len " + (w.minLen || "any") + "–" + (w.maxLen || "any"));
  if (w.similar) bits.push("similar names on");
  return bits.join(" · ");
}

/* ---------- user records ---------- */
async function getUser(env, uid) {
  const base = { watches: [], proUntil: 0, seen: {}, pending: [] };
  if (!env.RADAR_KV) return base;
  const raw = await env.RADAR_KV.get("user:" + uid);
  if (!raw) return base;
  try {
    const u = JSON.parse(raw);
    return { watches: Array.isArray(u.watches) ? u.watches : [],
      proUntil: Number(u.proUntil) || 0,
      seen: u.seen && typeof u.seen === "object" ? u.seen : {},
      pending: Array.isArray(u.pending) ? u.pending : [] };
  } catch { return base; }
}
async function putUser(env, uid, user) {
  if (env.RADAR_KV) await env.RADAR_KV.put("user:" + uid, JSON.stringify(user));
}
function isPro(user, now) { return (user.proUntil || 0) > (now || Date.now()); }
function watchLimit(user, now) { return isPro(user, now) ? PRO_LIMIT : FREE_LIMIT; }

async function addWatch(env, uid, input, now) {
  const t = now || Date.now();
  const v = validateWatch(input, t);
  if (v.error) return { ok: false, error: "invalid", message: v.error };
  const user = await getUser(env, uid);
  if (user.watches.length >= watchLimit(user, t)) {
    return isPro(user, t)
      ? { ok: false, error: "pro_limit", watches: user.watches,
          message: "Pro limit reached (" + PRO_LIMIT + " watches). Delete one first: /mywatches" }
      : { ok: false, error: "free_limit", watches: user.watches,
          message: "Free plan includes 1 watch with alerts delayed 6 hours. Pro (100⭐/30 days) gives up to " +
            PRO_LIMIT + " watches with alerts on the next check — /pro to upgrade." };
  }
  user.watches.push(v.watch);
  await putUser(env, uid, user);
  return { ok: true, watch: v.watch, watches: user.watches };
}
async function deleteWatch(env, uid, idOrIndex) {
  const user = await getUser(env, uid);
  let idx = user.watches.findIndex(w => w.id === idOrIndex);
  if (idx < 0 && /^\d+$/.test(String(idOrIndex))) idx = Number(idOrIndex) - 1;
  if (idx < 0 || idx >= user.watches.length)
    return { ok: false, error: "not_found", watches: user.watches };
  const removed = user.watches.splice(idx, 1)[0];
  await putUser(env, uid, user);
  return { ok: true, removed, watches: user.watches };
}

/* ---------- Pro (Telegram Stars) ---------- */
async function grantPro(env, userId, chargeId, now) {
  const t = now || Date.now();
  const user = await getUser(env, userId);
  if (env.RADAR_KV && chargeId) {
    const dedupeKey = "pay:" + chargeId;
    if (await env.RADAR_KV.get(dedupeKey))
      return { granted: false, proUntil: user.proUntil };
    await env.RADAR_KV.put(dedupeKey, "1", { expirationTtl: 60 * 60 * 24 * 90 });
  }
  user.proUntil = Math.max(user.proUntil || 0, t) + PRO_DAYS * 86400000;
  await putUser(env, userId, user);
  return { granted: true, proUntil: user.proUntil };
}
function proPayload(uid) {
  return "v1:" + uid + ":pro:" + Math.random().toString(36).slice(2, 10);
}

/* ---------- apiton catalog ---------- */
function parseTimeMs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v).trim())) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n; /* unix seconds vs milliseconds */
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}
function normalizeItem(raw) {
  if (!raw || !raw.name) return null;
  return {
    name: normalizeName(raw.name),
    status: raw.status === "auction" ? "auction" : "sale",
    /* null (not 0) when apiton gives no usable price — never invent one */
    price: raw.price == null || !Number.isFinite(Number(raw.price))
      ? null : Number(raw.price),
    price_source: raw.price_source || null,
    auction_end: raw.auction_end != null ? raw.auction_end : null,
    changed_at: raw.changed_at != null ? raw.changed_at : null,
    name_len: raw.name_len != null ? raw.name_len : normalizeName(raw.name).length,
    nft_address: raw.nft_address || null };
}
async function fetchCatalog(env, limit, fetchFn, timeoutMs) {
  const headers = { "content-type": "application/json" };
  if (env.APITON_KEY) headers["Authorization"] = "Bearer " + env.APITON_KEY;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || APITON_TIMEOUT_MS) : null;
  let r;
  try {
    r = await (fetchFn || fetch)(APITON_URL, {
      method: "POST", headers, signal: ctrl ? ctrl.signal : undefined,
      body: JSON.stringify({ kind: "username", statuses: ["auction", "sale"],
        sort: "changed", limit: limit || 500 }) });
  } catch (e) {
    if (e && (e.name === "AbortError" || /abort/i.test(String(e.message || e))))
      throw new Error("apiton timeout after " + (timeoutMs || APITON_TIMEOUT_MS) + "ms");
    throw e;
  } finally { if (timer) clearTimeout(timer); }
  if (!r.ok) throw new Error("apiton HTTP " + r.status);
  const data = await r.json();
  const rawItems = Array.isArray(data) ? data :
    (data && (data.items || (data.result && data.result.items) ||
      (data.data && data.data.items))) || null;
  if (!Array.isArray(rawItems)) throw new Error("apiton response shape unexpected");
  return rawItems.map(normalizeItem).filter(Boolean);
}

/* Single live item (v2.Nft/Username). Returns a catalog-shaped item,
   or null when the name is not listed (available/unavailable).
   Auction price = current highest bid, else next minimum bid, else
   the configured start minimum — never invented. Jetton-priced sales
   keep price null (not a TON price). */
function normalizeUsernameItem(name, data) {
  if (!data || typeof data !== "object") throw new Error("apiton response shape unexpected");
  const status = data.status;
  if (status === "available" || status === "unavailable" || status === "not_listed")
    return null;
  if (status === "auction") {
    const a = data.auction || {};
    const price = a.last_bid && Number.isFinite(Number(a.last_bid.amount))
      ? Number(a.last_bid.amount)
      : Number.isFinite(Number(a.next_min_bid)) ? Number(a.next_min_bid)
      : a.config && Number.isFinite(Number(a.config.start_min_bid))
        ? Number(a.config.start_min_bid) : null;
    return { name: normalizeName(name), status: "auction", price,
      price_source: "chain", auction_end: a.end_time || null,
      changed_at: (a.last_bid && a.last_bid.time) || null,
      name_len: normalizeName(name).length, nft_address: data.address || null };
  }
  if (status === "sale") {
    const s = data.sale || {};
    return { name: normalizeName(name), status: "sale",
      price: !s.currency && Number.isFinite(Number(s.price)) ? Number(s.price) : null,
      price_source: "chain", auction_end: null, changed_at: null,
      name_len: normalizeName(name).length, nft_address: data.address || null };
  }
  throw new Error("apiton username status unexpected: " + String(status));
}
async function fetchUsernameOnce(env, name, fetchFn, timeoutMs) {
  const headers = { "content-type": "application/json" };
  if (env.APITON_KEY) headers["Authorization"] = "Bearer " + env.APITON_KEY;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let r;
  try {
    r = await (fetchFn || fetch)(APITON_USERNAME_URL, {
      method: "POST", headers, signal: ctrl ? ctrl.signal : undefined,
      body: JSON.stringify({ username: normalizeName(name) }) });
  } catch (e) {
    if (e && (e.name === "AbortError" || /abort/i.test(String(e.message || e))))
      throw new Error("apiton username timeout after " + timeoutMs + "ms");
    throw e;
  } finally { if (timer) clearTimeout(timer); }
  if (!r.ok) throw new Error("apiton username HTTP " + r.status);
  return normalizeUsernameItem(name, await r.json());
}
const sleep = ms => new Promise(res => setTimeout(res, ms));
/* Check exact-watch names during a catalog outage. users: [{uid,user}].
   opts: { now, fetchFn, gapMs, cap, budget } for tests. */
async function runExactFallback(env, users, opts) {
  opts = opts || {};
  const now = opts.now || Date.now();
  const out = { items: [], checked: 0, found: 0, errors: 0, attempts: 0,
    skipped: 0, budgetExhausted: false };
  const names = [...new Set(users.flatMap(({ user }) =>
    (user.watches || []).filter(w => w.mode === "exact")
      .map(w => normalizeName(w.keyword))).filter(n => n.length >= 4))].sort();
  /* names <4 chars: endpoint requires 4-128; they wait for catalog */
  out.skipped = users.reduce((n, { user }) => n + (user.watches || [])
    .filter(w => w.mode === "exact" && normalizeName(w.keyword).length < 4).length, 0);
  if (!names.length) return out;
  const cap = opts.cap || EXACT_FALLBACK_CAP;
  let batch = names;
  if (names.length > cap) {
    let cursor = 0;
    if (env.RADAR_KV) {
      cursor = Number(await env.RADAR_KV.get("fallback:cursor")) || 0;
      await env.RADAR_KV.put("fallback:cursor",
        String((cursor + cap) % names.length));
    }
    batch = Array.from({ length: cap }, (_, i) => names[(cursor + i) % names.length]);
    out.skipped += names.length - cap;
  }
  const budgetKey = "fallback:budget:" + new Date(now).toISOString().slice(0, 10);
  let used = env.RADAR_KV ? Number(await env.RADAR_KV.get(budgetKey)) || 0 : 0;
  const budget = opts.budget || EXACT_FALLBACK_DAILY_BUDGET;
  const gap = opts.gapMs == null ? EXACT_FALLBACK_GAP_MS : opts.gapMs;
  for (const name of batch) {
    let item = null, done = false;
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      if (used >= budget) { out.budgetExhausted = true; break; }
      if (out.attempts > 0 && gap > 0) await sleep(gap);
      used++; out.attempts++;
      try {
        item = await fetchUsernameOnce(env, name, opts.fetchFn,
          opts.timeoutMs || EXACT_FALLBACK_TIMEOUT_MS);
        done = true;
      } catch (e) { if (attempt === 1) out.errors++; }
    }
    if (out.budgetExhausted && !done) { out.skipped++; continue; }
    out.checked++;
    if (item) { out.items.push(item); out.found++; }
  }
  if (env.RADAR_KV)
    await env.RADAR_KV.put(budgetKey, String(used), { expirationTtl: 172800 });
  /* record fallback health alongside catalog health for honest notes */
  if (env.RADAR_KV) {
    const health = (await getFeedHealth(env)) || {};
    health.fallback = { at: now, checked: out.checked, found: out.found,
      errors: out.errors, skipped: out.skipped,
      budgetExhausted: out.budgetExhausted };
    await env.RADAR_KV.put("feed:health", JSON.stringify(health));
  }
  return out;
}

/* ---------- feed health ---------- */
async function getFeedHealth(env) {
  if (!env.RADAR_KV) return null;
  const raw = await env.RADAR_KV.get("feed:health");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
async function recordFeedHealth(env, ok, error, now) {
  if (!env.RADAR_KV) return null;
  const prev = (await getFeedHealth(env)) || {};
  const t = now || Date.now();
  const health = ok
    ? { lastSuccessAt: t, lastError: null, lastErrorAt: prev.lastErrorAt || null,
        recoveredFrom: prev.lastError ? (prev.lastSuccessAt || prev.lastErrorAt || null) : null,
        fallback: prev.fallback || null }
    : { lastSuccessAt: prev.lastSuccessAt || null,
        lastError: String(error || "unknown"), lastErrorAt: t,
        fallback: prev.fallback || null };
  await env.RADAR_KV.put("feed:health", JSON.stringify(health));
  return health;
}
function feedIsDelayed(health, now) {
  if (!health) return false;
  const t = now || Date.now();
  if (health.lastError && (!health.lastSuccessAt ||
      (health.lastErrorAt || 0) > health.lastSuccessAt)) return true;
  return !!health.lastSuccessAt && t - health.lastSuccessAt > FEED_STALE_MS;
}
async function feedDelayNote(env, now) {
  const health = await getFeedHealth(env);
  if (!feedIsDelayed(health, now)) return "";
  const since = health.lastSuccessAt
    ? " Last successful check: " + new Date(health.lastSuccessAt).toISOString().slice(0, 16).replace("T", " ") + " UTC."
    : "";
  const fb = health.fallback;
  const fbWorking = fb && Date.now() - fb.at < 3600000 && fb.checked > 0;
  return "\n\n⚠️ Listing feed delayed: the catalog is not answering. " +
    (fbWorking
      ? "Exact-name watches are still checked directly each run; contains/starts/ends " +
        "and similar-name watches wait until the catalog recovers. "
      : "Exact-name watches are checked directly each run when the source answers; " +
        "contains/starts/ends and similar-name watches wait until the catalog recovers. ") +
    "Your watches are safe and full checking resumes automatically." + since;
}

/* ---------- alerts ---------- */
function fmtTon(n) {
  const v = Number(n) || 0;
  return String(Math.round(v * 1000) / 1000);
}
function fmtCountdown(ms) {
  if (ms <= 0) return "ended";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return mins + "m";
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h < 48) return h + "h" + (m ? " " + m + "m" : "");
  const d = Math.floor(h / 24);
  return d + "d " + (h % 24) + "h";
}
const EVENT_LABELS = { new_match: "New match", price_drop: "Price drop",
  ending_soon: "Ending soon" };
function formatAlert(item, watch, match, eventTypes, opts) {
  opts = opts || {};
  const now = opts.now || Date.now();
  const labels = eventTypes.map(e => EVENT_LABELS[e] || e).join(" · ");
  const lines = [
    "📡 NameRadar — " + labels,
    "@" + item.name + " — " + (item.status === "auction" ? "auction" : "for sale"),
    "Price: " + (item.price == null ? "unknown" : fmtTon(item.price) + " TON") +
      (opts.prevPrice != null && eventTypes.includes("price_drop")
        ? " (was " + fmtTon(opts.prevPrice) + " TON)" : "")];
  const endMs = parseTimeMs(item.auction_end);
  if (item.status === "auction" && endMs)
    lines.push(endMs > now ? "Ends in " + fmtCountdown(endMs - now) : "Auction ended");
  lines.push("Why: " + match.why + " (" + match.matchType + " match, watch: " +
    describeWatch(watch) + ")");
  lines.push("https://fragment.com/username/" + item.name);
  if (opts.viaFallback)
    lines.push("⚠️ Note: the listing catalog is delayed, so this exact name was checked " +
      "directly. Verify on Fragment before bidding.");
  else if (opts.feedDelayed)
    lines.push("⚠️ Note: the listing feed was delayed before this check, so this may have " +
      "appeared earlier. Verify on Fragment before bidding.");
  if (opts.delayed)
    lines.push("⏳ Delayed alert — Free plan alerts arrive 6 hours late. " +
      "Pro (100⭐/30 days) alerts on the next check: /pro");
  return lines.join("\n");
}

/* One cron run: deliver due delayed alerts, then poll apiton once and
   match every user's watches. opts: { now, items, fetchFn } for tests. */
async function runPoll(env, opts) {
  opts = opts || {};
  const now = opts.now || Date.now();
  const stats = { users: 0, items: 0, alerts: 0, queued: 0, delivered: 0,
    capped: 0, error: null, fallback: null };
  if (!env.RADAR_KV) { stats.error = "no-kv"; return stats; }
  const list = await env.RADAR_KV.list({ prefix: "user:" });
  const users = [];
  for (const k of list.keys)
    users.push({ uid: k.name.slice(5), user: await getUser(env, k.name.slice(5)) });
  let items = opts.items || null;
  let feedDelayed = false, viaFallback = false;
  if (!items) {
    const prevHealth = await getFeedHealth(env);
    try {
      items = await fetchCatalog(env, 500, opts.fetchFn);
      feedDelayed = feedIsDelayed(prevHealth, now);
      await recordFeedHealth(env, true, null, now);
    } catch (e) {
      stats.error = String(e && e.message || e);
      await recordFeedHealth(env, false, stats.error, now);
      /* catalog down: exact watches still get checked directly */
      const fb = await runExactFallback(env, users,
        Object.assign({}, opts, { now })).catch(() => null);
      items = fb ? fb.items : [];
      viaFallback = !!fb;
      stats.fallback = fb ? { checked: fb.checked, found: fb.found,
        errors: fb.errors, attempts: fb.attempts, skipped: fb.skipped,
        budgetExhausted: fb.budgetExhausted } : null;
    }
  }
  stats.items = items.length;
  for (const { uid, user } of users) {
    stats.users++;
    let dirty = false;
    /* 1. deliver due delayed (Free) alerts */
    if (user.pending.length) {
      const due = user.pending.filter(p => p.deliverAt <= now);
      if (due.length) {
        user.pending = user.pending.filter(p => p.deliverAt > now);
        dirty = true;
        for (const p of due) {
          await send(env, uid, p.text).catch(() => null);
          stats.delivered++;
        }
      }
    }
    /* 2. match watches against this poll's listings */
    if (user.watches.length && items.length) {
      const pro = isPro(user, now);
      /* best match per name: exact beats similar, one alert per name */
      const byName = new Map();
      for (const item of items) {
        for (const watch of user.watches) {
          const match = matchesWatch(watch, item);
          if (!match) continue;
          const cur = byName.get(item.name);
          if (!cur || (cur.match.matchType !== "exact" && match.matchType === "exact"))
            byName.set(item.name, { item, watch, match });
        }
      }
      const texts = [];
      const cappedNames = [];
      for (const { item, watch, match } of byName.values()) {
        const seen = user.seen[item.name];
        const events = [];
        if (!seen) events.push("new_match");
        else if (seen.price > 0 && item.price < seen.price &&
                 item.price <= seen.price * PRICE_DROP_RATIO + 1e-9)
          events.push("price_drop");
        const endMs = parseTimeMs(item.auction_end);
        if (item.status === "auction" && endMs && endMs > now &&
            endMs - now <= ENDING_SOON_MS &&
            !(seen && (seen.events || []).includes("ending_soon")))
          events.push("ending_soon");
        if (!events.length) continue;
        /* dedupe keys per user+name+eventType+price (belt and braces
           alongside the seen map, e.g. if a record is ever rebuilt) */
        const fresh = [];
        for (const ev of events) {
          const dk = "alert:" + uid + ":" + item.name + ":" + ev + ":" + fmtTon(item.price);
          if (!(await env.RADAR_KV.get(dk))) {
            await env.RADAR_KV.put(dk, "1", { expirationTtl: 60 * 60 * 24 * 90 });
            fresh.push(ev);
          }
        }
        /* record as seen/alerted even when capped into the summary */
        user.seen[item.name] = {
          price: item.price,
          events: [...new Set([...((seen && seen.events) || []), ...events])],
          status: item.status, lastAlertAt: now };
        dirty = true;
        if (!fresh.length) continue;
        const text = formatAlert(item, watch, match, fresh,
          { now, delayed: !pro, feedDelayed, viaFallback,
            prevPrice: seen ? seen.price : null });
        if (texts.length < ALERT_CAP) texts.push(text);
        else cappedNames.push("@" + item.name);
      }
      if (cappedNames.length) {
        stats.capped += cappedNames.length;
        texts.push("📡 NameRadar — +" + cappedNames.length +
          " more matches this check: " + cappedNames.slice(0, 20).join(", ") +
          (cappedNames.length > 20 ? ", …" : "") +
          "\nOpen the app to review your watches." +
          (pro ? "" : "\n⏳ Delayed alert — Free plan alerts arrive 6 hours late. Pro: /pro"));
      }
      for (const text of texts) {
        if (pro) {
          await send(env, uid, text).catch(() => null);
          stats.alerts++;
        } else {
          user.pending.push({ deliverAt: now + FREE_DELAY_MS, text });
          stats.queued++;
          dirty = true;
        }
      }
      /* keep the seen map bounded */
      const seenNames = Object.keys(user.seen);
      if (seenNames.length > 1000) {
        seenNames.sort((a, b) =>
          (user.seen[a].lastAlertAt || 0) - (user.seen[b].lastAlertAt || 0));
        for (const n of seenNames.slice(0, seenNames.length - 1000))
          delete user.seen[n];
        dirty = true;
      }
    }
    if (dirty) await putUser(env, uid, user);
  }
  return stats;
}

/* ---------- bot commands ---------- */
const PLANS_TEXT =
  "Free: 1 watch, alerts delayed 6 hours.\n" +
  "Pro: 100⭐/30 days — up to " + PRO_LIMIT + " watches, alerts on the next check (every ~10 min).";
async function handleMessage(env, msg) {
  const chatId = msg.chat.id;
  const uid = String((msg.from && msg.from.id) || chatId);
  const text = (msg.text || "").trim();
  const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();
  if (cmd === "/start") {
    return send(env, chatId,
      "📡 NameRadar\nWatch Telegram usernames on Fragment auctions and sales. " +
      "Set a keyword watch and get alerted when a matching name is listed, " +
      "drops in price, or an auction is about to end.\n\n" + PLANS_TEXT +
      "\n\nTry: /watch crypto starts max 50 similar\n" +
      "Listings data: apiton on-chain indexer (Fragment has no public API)." +
      await feedDelayNote(env),
      appButton());
  }
  if (cmd === "/help") {
    return send(env, chatId,
      "📡 NameRadar help\n\n" +
      "/watch <keyword> [contains|starts|ends|exact] [max <ton>] [len <min>-<max>] [similar]\n" +
      "  e.g. /watch crypto starts max 50 len 4-10 similar\n" +
      "/mywatches — your watches\n/del <n> — delete watch number n\n" +
      "/pro — Pro plan (100⭐/30 days)\n\n" + PLANS_TEXT +
      "\n\nAlerts fire on new matches, price drops of 10%+, and auctions ending within 2 hours. " +
      "Listings data: apiton on-chain indexer.", appButton());
  }
  if (cmd === "/watch") {
    const parsed = parseWatchCommand(text);
    if (parsed.error) return send(env, chatId, parsed.error);
    const r = await addWatch(env, uid, parsed.input);
    if (!r.ok) return send(env, chatId, "⚠️ " + r.message,
      r.error === "free_limit" ? appButton() : undefined);
    const user = await getUser(env, uid);
    return send(env, chatId,
      "✅ Watching: " + describeWatch(r.watch) + "\n" +
      (isPro(user)
        ? "Pro alerts land on the next check (every ~10 min)."
        : "Free alerts are delayed 6 hours. Pro (100⭐/30 days) alerts on the next check — /pro") +
      "\n/mywatches to review." + await feedDelayNote(env), appButton());
  }
  if (cmd === "/mywatches") {
    const user = await getUser(env, uid);
    if (!user.watches.length)
      return send(env, chatId,
        "No watches yet. Add one:\n/watch crypto starts max 50 similar", appButton());
    const lines = user.watches.map((w, i) => (i + 1) + ". " + describeWatch(w));
    return send(env, chatId,
      "📡 Your watches (" + user.watches.length + "/" + watchLimit(user) + ", " +
      (isPro(user) ? "Pro" : "Free — alerts delayed 6h") + "):\n" + lines.join("\n") +
      "\n\nDelete one with /del <n>, e.g. /del 1" + await feedDelayNote(env), appButton());
  }
  if (cmd === "/del") {
    const arg = text.split(/\s+/)[1];
    if (!arg) return send(env, chatId, "Usage: /del <n> — see /mywatches for numbers.");
    const r = await deleteWatch(env, uid, arg);
    if (!r.ok) return send(env, chatId, "No watch #" + arg + ". See /mywatches.");
    return send(env, chatId, "🗑 Deleted watch: " + describeWatch(r.removed) +
      "\n" + r.watches.length + " watch(es) left.");
  }
  if (cmd === "/pro") {
    const user = await getUser(env, uid);
    await send(env, chatId,
      "👑 NameRadar Pro — 100⭐ for 30 days.\nUp to " + PRO_LIMIT +
      " watches, alerts on the next check (every ~10 min) instead of 6 hours late." +
      (isPro(user)
        ? "\nYou're Pro until " + new Date(user.proUntil).toISOString().slice(0, 10) +
          " — buying again stacks another 30 days."
        : ""));
    return tg(env, "sendInvoice", {
      chat_id: chatId,
      title: "NameRadar Pro (30 days)",
      description: "Up to " + PRO_LIMIT + " username watches with alerts on the next check.",
      payload: proPayload(uid), provider_token: "", currency: "XTR",
      prices: [{ label: "NameRadar Pro (30 days)", amount: PRO_STARS }] });
  }
  return send(env, chatId, "Send /watch <keyword> to start tracking, /mywatches, /pro — or open the app 👇",
    appButton());
}
async function handleUpdate(env, update) {
  if (update.message && update.message.successful_payment) {
    const sp = update.message.successful_payment;
    const parts = (sp.invoice_payload || "").split(":");
    const uid = parts[1] || String(update.message.from && update.message.from.id || "");
    if (sp.currency === "XTR" && sp.total_amount === PRO_STARS && uid) {
      const r = await grantPro(env, uid, sp.telegram_payment_charge_id);
      if (r.granted) await send(env, update.message.chat.id,
        "✅ NameRadar Pro active until " + new Date(r.proUntil).toISOString().slice(0, 10) +
        ". Up to " + PRO_LIMIT + " watches, alerts on the next check. /watch to add more.");
    }
    return;
  }
  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    const ok = (q.invoice_payload || "").startsWith("v1:") &&
      (q.invoice_payload || "").includes(":pro:") &&
      q.currency === "XTR" && q.total_amount === PRO_STARS;
    return tg(env, "answerPreCheckoutQuery", { pre_checkout_query_id: q.id, ok: !!ok,
      error_message: ok ? undefined : "Invalid invoice" });
  }
  if (update.message) return handleMessage(env, update.message);
}

/* ---------- Mini App feed ---------- */
function feedPayload(cached, now, extra) {
  const ageMs = Math.max(0, now - cached.at);
  const live = [], ended = [];
  for (const i of cached.items || []) {
    const endMs = parseTimeMs(i.auction_end);
    if (i.status === "auction" && endMs && endMs <= now) ended.push(i);
    else live.push(i);
  }
  const stale = ageMs > FEED_STALE_MS || !!(extra && extra.stale);
  return Object.assign({
    ok: true, items: live, source: "apiton", cached: true,
    fetchedAt: new Date(cached.at).toISOString(), ageMs,
    stale, endedHidden: ended.length,
    error: stale ? (cached.lastError
      ? "Listing feed unavailable (" + cached.lastError + ")"
      : "Listing feed delayed") : null
  }, extra && extra.cached === false ? { cached: false } : {});
}
async function refreshFeedCache(env, opts) {
  opts = opts || {};
  const now = opts.now || Date.now();
  const iso = v => { const t = parseTimeMs(v);
    return t ? new Date(t).toISOString() : null; };
  try {
    const items = (await fetchCatalog(env, 30, opts.fetchFn)).map(i => ({
      name: i.name, status: i.status, price: i.price,
      auction_end: iso(i.auction_end), changed_at: iso(i.changed_at) }));
    const cached = { at: now, items, lastError: null, lastErrorAt: null };
    if (env.RADAR_KV)
      await env.RADAR_KV.put("feed:cache", JSON.stringify(cached));
    await recordFeedHealth(env, true, null, now);
    return cached;
  } catch (e) {
    const msg = String(e && e.message || e);
    await recordFeedHealth(env, false, msg, now);
    if (env.RADAR_KV && opts.cached) {
      const kept = Object.assign({}, opts.cached,
        { lastError: msg, lastErrorAt: now });
      await env.RADAR_KV.put("feed:cache", JSON.stringify(kept));
      return kept;
    }
    throw e;
  }
}
/* Stale-while-revalidate: a cached feed answers instantly (never a ~20s
   wait on a dead upstream); refresh happens in the background via ctx,
   or inline only when forced / no cache exists (6s apiton timeout). */
async function getFeed(env, opts, ctx) {
  opts = opts || {};
  const now = opts.now || Date.now();
  let cached = null;
  if (env.RADAR_KV) {
    const raw = await env.RADAR_KV.get("feed:cache");
    if (raw) { try { cached = JSON.parse(raw); } catch { cached = null; } }
  }
  if (cached && Array.isArray(cached.items)) {
    const ageMs = now - cached.at;
    if (ageMs < FEED_CACHE_MS && !opts.force)
      return feedPayload(cached, now);
    if (!opts.force) {
      const refresh = refreshFeedCache(env, Object.assign({}, opts, { cached }))
        .catch(() => null);
      if (ctx && ctx.waitUntil) ctx.waitUntil(refresh);
      else if (opts.awaitRefresh) await refresh;
      return feedPayload(cached, now);
    }
    try {
      const fresh = await refreshFeedCache(env, Object.assign({}, opts, { cached }));
      return feedPayload(fresh, now,
        fresh.lastError ? { stale: true } : { cached: false });
    } catch (e) {
      return feedPayload(cached, now, { stale: true });
    }
  }
  try {
    const fresh = await refreshFeedCache(env, opts);
    return feedPayload(fresh, now, { cached: false });
  } catch (e) {
    return { ok: false, items: [], source: "apiton", stale: true,
      fetchedAt: null, endedHidden: 0,
      error: "Listing feed unavailable (" + String(e && e.message || e) + ")" };
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runPoll(env).catch(() => {}));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return json({ ok: true });
    if (url.pathname === "/")
      return new Response("NameRadar bot is running. Listings data: apiton on-chain indexer. " +
        "Open Telegram and send it /start.", { headers: { "content-type": "text/plain" } });
    if (url.pathname === "/setup") {
      if (!env.SETUP_KEY || url.searchParams.get("key") !== env.SETUP_KEY)
        return new Response("Forbidden — wrong or missing setup key.", { status: 403 });
      const hook = await tg(env, "setWebhook", { url: url.origin + "/webhook",
        secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message", "pre_checkout_query"] });
      const cmds = await tg(env, "setMyCommands", { commands: [
        { command: "start", description: "Open NameRadar" },
        { command: "watch", description: "Watch a keyword, e.g. /watch crypto starts max 50" },
        { command: "mywatches", description: "Your watches" },
        { command: "del", description: "Delete a watch by number" },
        { command: "pro", description: "Pro plan (100 Stars / 30 days)" },
        { command: "help", description: "Help" } ] });
      return new Response("Setup complete. Webhook: " + (hook.ok ? "ok" : JSON.stringify(hook)) +
        ". Commands: " + (cmds.ok ? "ok" : "failed") +
        ". KV bound: " + (env.RADAR_KV ? "yes" : "no") +
        ". APITON_KEY set: " + (env.APITON_KEY ? "yes" : "no (anonymous quota)") + ".",
        { headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/webhook" && req.method === "POST") {
      if (env.WEBHOOK_SECRET &&
          req.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET)
        return new Response("not found", { status: 404 });
      const update = await req.json().catch(() => null);
      if (update) await handleUpdate(env, update);
      return json({ ok: true });
    }
    if (url.pathname === "/api/feed" && req.method === "GET") {
      return json(await getFeed(env,
        { force: url.searchParams.get("refresh") === "1" }, ctx));
    }
    if (url.pathname.startsWith("/api/") && req.method === "POST") {
      if (!env.RADAR_KV) return json({ ok: false, error: "Storage unavailable." }, 503);
      const body = await req.json().catch(() => ({}));
      const user = await validateInitData(env, body.initData);
      if (!user) return json({ ok: false, error: "Open this inside Telegram." }, 401);
      const uid = String(user.id);
      if (url.pathname === "/api/state") {
        const u = await getUser(env, uid);
        return json({ ok: true, pro: isPro(u), proUntil: u.proUntil,
          watches: u.watches, pendingCount: u.pending.length,
          limits: { free: FREE_LIMIT, pro: PRO_LIMIT },
          proStars: PRO_STARS, proDays: PRO_DAYS });
      }
      if (url.pathname === "/api/watch/add") {
        const r = await addWatch(env, uid, body.watch || {});
        if (!r.ok) return json({ ok: false, error: r.error, message: r.message,
          watches: r.watches || [] }, r.error === "invalid" ? 400 : 403);
        return json({ ok: true, watch: r.watch, watches: r.watches });
      }
      if (url.pathname === "/api/watch/delete") {
        const r = await deleteWatch(env, uid, body.id);
        return json({ ok: true, watches: r.watches });
      }
      if (url.pathname === "/api/pro/invoice") {
        const r = await tg(env, "createInvoiceLink", {
          title: "NameRadar Pro (30 days)",
          description: "Up to " + PRO_LIMIT + " username watches with alerts on the next check.",
          payload: proPayload(uid), currency: "XTR",
          prices: [{ label: "NameRadar Pro (30 days)", amount: PRO_STARS }] });
        if (!r.ok) return json({ ok: false, error: "Could not create invoice." }, 502);
        return json({ ok: true, link: r.result });
      }
    }
    return new Response("not found", { status: 404 });
  }
};
/* Exported for tests */
export const _test = { handleMessage, handleUpdate, validateInitData,
  matchesWatch, editDistance, validateWatch, parseWatchCommand, describeWatch,
  addWatch, deleteWatch, getUser, putUser, isPro, grantPro, runPoll,
  fetchCatalog, fetchUsernameOnce, normalizeUsernameItem, runExactFallback,
  getFeed, refreshFeedCache, getFeedHealth, recordFeedHealth,
  feedIsDelayed, feedDelayNote, formatAlert, parseTimeMs, normalizeItem,
  PRO_STARS, FREE_LIMIT, PRO_LIMIT, FREE_DELAY_MS, ALERT_CAP };
