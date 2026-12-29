/* NameRadar helpers — pure matching + formatting. Node-testable (UMD). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NRHelpers = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MODES = ["contains", "starts", "ends", "exact"];

  function normalizeName(name) {
    return String(name == null ? "" : name).trim().toLowerCase().replace(/^@+/, "");
  }

  /* Strip the decoration people pad names with: digits and underscores. */
  function stripDecor(name) {
    return normalizeName(name).replace(/[0-9_]/g, "");
  }

  function levenshtein(a, b) {
    a = String(a); b = String(b);
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }

  /* Similar = close spelling anywhere in the name. True when the stripped
     name contains the stripped keyword, or any window of the name (or its
     stripped form) within 2 chars of the keyword's length is within edit
     distance 2 of the keyword. Catches crypt0king ~ crypto, c_r_y_p_t_o. */
  function similarMatch(name, keyword) {
    var n = normalizeName(name), k = normalizeName(keyword);
    if (!k) return false;
    var sn = stripDecor(n), sk = stripDecor(k);
    if (sk && sn.indexOf(sk) !== -1) return true;
    var forms = [n, sn];
    for (var f = 0; f < forms.length; f++) {
      var s = forms[f];
      for (var len = Math.max(1, k.length - 2); len <= k.length + 2; len++) {
        for (var i = 0; i + len <= s.length; i++) {
          if (levenshtein(k, s.slice(i, i + len)) <= 2) return true;
        }
      }
    }
    return false;
  }

  function keywordMatch(name, watch) {
    var n = normalizeName(name), k = normalizeName(watch && watch.keyword);
    if (!k) return true;
    var mode = MODES.indexOf(watch.mode) !== -1 ? watch.mode : "contains";
    var hit =
      mode === "contains" ? n.indexOf(k) !== -1 :
      mode === "starts" ? n.indexOf(k) === 0 :
      mode === "ends" ? n.slice(-k.length) === k :
      n === k;
    if (hit) return true;
    return !!(watch.similar && similarMatch(n, k));
  }

  /* item: {name, price}  watch: {keyword, mode, minLen, maxLen, maxTon, similar}
     Length counts the bare username (no @). A maxTon watch needs a known
     price at or under the cap — unknown price does not match. */
  function matchesWatch(item, watch) {
    if (!item || !watch) return false;
    var n = normalizeName(item.name);
    if (!n) return false;
    if (watch.minLen != null && watch.minLen > 0 && n.length < watch.minLen) return false;
    if (watch.maxLen != null && watch.maxLen > 0 && n.length > watch.maxLen) return false;
    if (watch.maxTon != null && watch.maxTon > 0) {
      if (item.price == null || isNaN(Number(item.price))) return false;
      if (Number(item.price) > Number(watch.maxTon)) return false;
    }
    return keywordMatch(n, watch);
  }

  function validateWatch(input) {
    input = input || {};
    var errors = [];
    var keyword = normalizeName(input.keyword).replace(/\s+/g, "");
    if (!keyword) errors.push("Enter a keyword to watch.");
    else if (!/^[a-z0-9_]+$/.test(keyword)) errors.push("Keyword can use letters, numbers and underscores only.");
    else if (keyword.length > 32) errors.push("Keyword is too long (32 characters max).");

    var mode = MODES.indexOf(input.mode) !== -1 ? input.mode : "contains";

    function lenOrNull(v, label) {
      if (v == null || v === "") return null;
      var n = Number(v);
      if (!isFinite(n) || n < 1 || n > 32 || Math.floor(n) !== n) {
        errors.push(label + " must be a whole number between 1 and 32.");
        return null;
      }
      return n;
    }
    var minLen = lenOrNull(input.minLen, "Minimum length");
    var maxLen = lenOrNull(input.maxLen, "Maximum length");
    if (minLen != null && maxLen != null && minLen > maxLen) {
      errors.push("Minimum length cannot be more than maximum length.");
    }

    var maxTon = null;
    if (input.maxTon != null && input.maxTon !== "") {
      maxTon = Number(input.maxTon);
      if (!isFinite(maxTon) || maxTon <= 0) {
        errors.push("Maximum price must be more than 0 TON.");
        maxTon = null;
      }
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      watch: {
        keyword: keyword, mode: mode,
        minLen: minLen, maxLen: maxLen, maxTon: maxTon,
        similar: !!input.similar
      }
    };
  }

  var MODE_LABEL = { contains: "contains", starts: "starts with", ends: "ends with", exact: "exactly" };

  function describeWatch(w) {
    if (!w) return "";
    var parts = [(MODE_LABEL[w.mode] || "contains") + " \"" + normalizeName(w.keyword) + "\""];
    if (w.minLen != null && w.maxLen != null) parts.push(w.minLen + "–" + w.maxLen + " chars");
    else if (w.minLen != null) parts.push("at least " + w.minLen + " chars");
    else if (w.maxLen != null) parts.push("up to " + w.maxLen + " chars");
    if (w.maxTon != null) parts.push("≤ " + trimNum(w.maxTon) + " TON");
    if (w.similar) parts.push("similar spellings on");
    return parts.join(" · ");
  }

  function trimNum(n) {
    var s = Number(n).toFixed(4).replace(/\.?0+$/, "");
    var bits = s.split(".");
    bits[0] = bits[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return bits.join(".");
  }

  function formatTon(price) {
    if (price == null || price === "" || isNaN(Number(price))) return "Price unknown";
    return trimNum(price) + " TON";
  }

  /* end/now: ms epoch or ISO string. */
  function toMs(v) {
    if (v == null || v === "") return null;
    var n = typeof v === "number" ? v : Date.parse(v);
    if (isNaN(n)) return null;
    return n < 1e12 ? n * 1000 : n; /* tolerate seconds */
  }

  function formatCountdown(end, now) {
    var e = toMs(end);
    if (e == null) return "";
    var diff = e - (now == null ? Date.now() : now);
    if (diff <= 0) return "Ended";
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return "Under 1m left";
    if (mins < 60) return mins + "m left";
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + "h " + (mins % 60) + "m left";
    var days = Math.floor(hours / 24);
    return days + "d " + (hours % 24) + "h left";
  }

  function timeAgo(ts, now) {
    var t = toMs(ts);
    if (t == null) return "";
    var diff = (now == null ? Date.now() : now) - t;
    if (diff < 60000) return "just now";
    var mins = Math.floor(diff / 60000);
    if (mins < 60) return mins + "m ago";
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + "h ago";
    return Math.floor(hours / 24) + "d ago";
  }

  var STALE_AFTER_MS = 20 * 60000; /* poll is ~10 min; 2 missed sweeps = delayed */

  function isEnded(item, now) {
    if (!item || item.status !== "auction") return false;
    var e = toMs(item.auction_end);
    return e != null && e <= (now == null ? Date.now() : now);
  }

  /* Honest freshness from an /api/feed payload. Stale when the server
     flags it, or when the last successful fetch is older than two poll
     cycles — never present old listings as current. */
  function feedState(data, now) {
    data = data || {};
    var t = now == null ? Date.now() : now;
    var fetched = toMs(data.fetchedAt);
    var ageMs = fetched == null ? null : Math.max(0, t - fetched);
    var stale = !!data.stale || (ageMs != null && ageMs > STALE_AFTER_MS);
    return { stale: stale, fetchedAt: fetched, ageMs: ageMs,
      error: data.error || null };
  }

  function formatDateTime(ts) {
    var t = toMs(ts);
    if (t == null) return "";
    try {
      return new Date(t).toLocaleString(undefined,
        { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    } catch (e) { return new Date(t).toISOString().slice(0, 16).replace("T", " "); }
  }

  function fragmentUrl(name) {
    return "https://fragment.com/username/" + encodeURIComponent(normalizeName(name));
  }

  return {
    MODES: MODES,
    normalizeName: normalizeName,
    stripDecor: stripDecor,
    levenshtein: levenshtein,
    similarMatch: similarMatch,
    keywordMatch: keywordMatch,
    matchesWatch: matchesWatch,
    validateWatch: validateWatch,
    describeWatch: describeWatch,
    formatTon: formatTon,
    formatCountdown: formatCountdown,
    timeAgo: timeAgo,
    STALE_AFTER_MS: STALE_AFTER_MS,
    isEnded: isEnded,
    feedState: feedState,
    formatDateTime: formatDateTime,
    fragmentUrl: fragmentUrl
  };
});
