/* NameRadar unit tests — helpers matching + formatting. */
const H = require("./site/helpers.js");
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log("ok -", m); } else { fail++; console.error("FAIL:", m); } }
const W = (o) => Object.assign({ keyword: "crypto", mode: "contains", minLen: null, maxLen: null, maxTon: null, similar: false }, o);
const item = (name, price) => ({ name, price: price === undefined ? 10 : price });

/* normalize / strip / distance */
ok(H.normalizeName("  @CryptoKing ") === "cryptoking", "normalize strips @, case, space");
ok(H.stripDecor("c_r_y_p_t_o99") === "crypto", "stripDecor removes _ and digits");
ok(H.levenshtein("crypto", "crypto") === 0, "levenshtein identity");
ok(H.levenshtein("crypto", "crypt0") === 1, "levenshtein one sub");
ok(H.levenshtein("kitten", "sitting") === 3, "levenshtein classic");
ok(H.levenshtein("", "abc") === 3, "levenshtein empty");

/* modes */
ok(H.matchesWatch(item("cryptoking"), W({})), "contains hit");
ok(!H.matchesWatch(item("bitking"), W({})), "contains miss");
ok(H.matchesWatch(item("cryptoking"), W({ mode: "starts" })), "starts hit");
ok(!H.matchesWatch(item("kingcrypto"), W({ mode: "starts" })), "starts miss");
ok(H.matchesWatch(item("kingcrypto"), W({ mode: "ends" })), "ends hit");
ok(!H.matchesWatch(item("cryptoking"), W({ mode: "ends" })), "ends miss");
ok(H.matchesWatch(item("crypto"), W({ mode: "exact" })), "exact hit");
ok(!H.matchesWatch(item("cryptos"), W({ mode: "exact" })), "exact miss");
ok(H.matchesWatch(item("@CRYPTO"), W({ mode: "exact" })), "exact ignores @/case");
ok(H.matchesWatch(item("anything"), W({ keyword: "" })), "empty keyword passes keyword test");

/* similar */
ok(!H.matchesWatch(item("crypt0king"), W({})), "similar off: crypt0king misses crypto");
ok(H.matchesWatch(item("crypt0king"), W({ similar: true })), "similar on: crypt0king matches crypto");
ok(H.matchesWatch(item("c_r_y_p_t_o"), W({ similar: true })), "similar on: stripped underscores contain");
ok(H.matchesWatch(item("crypto99"), W({ similar: true, mode: "exact" })), "similar on: stripped digits, exact mode");
ok(H.matchesWatch(item("krypto"), W({ similar: true })), "similar on: krypto within edit distance");
ok(!H.matchesWatch(item("banana"), W({ similar: true })), "similar on: banana still misses");
ok(!H.matchesWatch(item("cryptography"), W({ similar: false, mode: "exact" })), "exact long name misses without similar");

/* length + price filters */
ok(H.matchesWatch(item("crypto"), W({ minLen: 6, maxLen: 6 })), "length bounds inclusive");
ok(!H.matchesWatch(item("crypto"), W({ minLen: 7 })), "minLen rejects short");
ok(!H.matchesWatch(item("cryptoking"), W({ maxLen: 8 })), "maxLen rejects long");
ok(H.matchesWatch(item("crypto", 50), W({ maxTon: 50 })), "price at cap matches");
ok(!H.matchesWatch(item("crypto", 50.01), W({ maxTon: 50 })), "price over cap rejected");
ok(!H.matchesWatch(item("crypto", null), W({ maxTon: 50 })), "unknown price rejected when cap set");
ok(H.matchesWatch(item("crypto", null), W({})), "unknown price fine without cap");
ok(!H.matchesWatch(null, W({})) && !H.matchesWatch(item("crypto"), null), "null inputs safe");
ok(!H.matchesWatch(item(""), W({})), "empty name rejected");

/* validate */
const v = H.validateWatch({ keyword: " @Crypto ", mode: "starts", minLen: "5", maxLen: "8", maxTon: "25", similar: 1 });
ok(v.ok && v.watch.keyword === "crypto" && v.watch.mode === "starts" &&
   v.watch.minLen === 5 && v.watch.maxLen === 8 && v.watch.maxTon === 25 && v.watch.similar === true,
   "validate normalizes a good watch");
ok(!H.validateWatch({ keyword: "" }).ok, "validate requires keyword");
ok(!H.validateWatch({ keyword: "bad-name!" }).ok, "validate rejects illegal chars");
ok(!H.validateWatch({ keyword: "crypto", minLen: 9, maxLen: 5 }).ok, "validate min>max");
ok(!H.validateWatch({ keyword: "crypto", maxTon: -3 }).ok, "validate negative price");
ok(!H.validateWatch({ keyword: "crypto", minLen: 2.5 }).ok, "validate fractional length");
ok(H.validateWatch({ keyword: "crypto", mode: "bogus" }).watch.mode === "contains", "validate mode falls back");
ok(H.validateWatch({ keyword: "crypto" }).watch.maxTon === null, "validate empty price -> null");

/* describe / format */
ok(H.describeWatch(W({ mode: "starts", minLen: 5, maxLen: 8, maxTon: 50, similar: true }))
   === 'starts with "crypto" · 5–8 chars · ≤ 50 TON · similar spellings on', "describeWatch full");
ok(H.formatTon(12.5) === "12.5 TON", "formatTon decimal");
ok(H.formatTon(1234.5000) === "1,234.5 TON", "formatTon thousands + trim");
ok(H.formatTon(0) === "0 TON", "formatTon zero");
ok(H.formatTon(null) === "Price unknown" && H.formatTon("x") === "Price unknown", "formatTon unknown");
ok(H.fragmentUrl("@Crypto") === "https://fragment.com/username/crypto", "fragmentUrl");

/* countdown / ago */
const now = Date.parse("2026-12-26T12:00:00Z");
ok(H.formatCountdown(now + 2 * 864e5 + 4 * 36e5, now) === "2d 4h left", "countdown days");
ok(H.formatCountdown(now + 3 * 36e5 + 12 * 6e4, now) === "3h 12m left", "countdown hours");
ok(H.formatCountdown(now + 12 * 6e4, now) === "12m left", "countdown minutes");
ok(H.formatCountdown(now + 30000, now) === "Under 1m left", "countdown sub-minute");
ok(H.formatCountdown(now - 1000, now) === "Ended", "countdown past");
ok(H.formatCountdown(null, now) === "" && H.formatCountdown("junk", now) === "", "countdown unknown empty");
ok(H.formatCountdown(new Date(now + 36e5).toISOString(), now) === "1h 0m left", "countdown ISO input");
ok(H.timeAgo(now - 30000, now) === "just now", "timeAgo just now");
ok(H.timeAgo(now - 5 * 6e4, now) === "5m ago", "timeAgo minutes");
ok(H.timeAgo(now - 2 * 36e5, now) === "2h ago", "timeAgo hours");
ok(H.timeAgo(now - 3 * 864e5, now) === "3d ago", "timeAgo days");

/* feed freshness / ended */
ok(H.isEnded({ status: "auction", auction_end: now - 1000 }, now), "isEnded past auction");
ok(!H.isEnded({ status: "auction", auction_end: now + 36e5 }, now), "isEnded live auction false");
ok(!H.isEnded({ status: "sale", auction_end: now - 1000 }, now), "isEnded sale never ended");
ok(H.feedState({ stale: true, fetchedAt: new Date(now).toISOString() }, now).stale,
  "feedState server stale flag honoured");
ok(H.feedState({ fetchedAt: new Date(now - 43 * 36e5).toISOString() }, now).stale,
  "feedState 43h-old feed is stale even without flag");
ok(!H.feedState({ fetchedAt: new Date(now - 5 * 6e4).toISOString() }, now).stale,
  "feedState 5m-old feed is fresh");
ok(H.formatDateTime(now).length > 5, "formatDateTime renders");

console.log(`\n${pass}/${pass + fail} unit tests passed`);
process.exit(fail ? 1 : 0);
