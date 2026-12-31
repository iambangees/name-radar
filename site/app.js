/* NameRadar Mini App */
(function () {
  "use strict";

  /* API: Vercel relay first (Telegram's in-app browser reaches it reliably),
     Worker direct as fallback. All data comes through this API — the site
     never calls apiton or Fragment directly. */
  var API_BASES = [
    "https://name-radar-api.vercel.app",
    "https://name-radar-bot.iambangees.workers.dev"
  ];

  var H = window.NRHelpers;
  var ICONS = window.NRIcons || {};
  var LS_KEY = "nameradar.watches.v1";
  var FEED_LS_KEY = "nameradar.feed.v1";
  var FREE_LIMIT = 1, PRO_LIMIT = 50, LOCAL_LIMIT = 50;

  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var initData = tg && tg.initData ? tg.initData : "";
  var inTelegram = !!initData;

  var state = {
    feed: [], fetchedAt: null, feedError: false, feedLoaded: false,
    feedStale: false, feedStaleError: null, endedHidden: 0,
    watches: [], pro: false, proUntil: null, pendingCount: 0,
    filter: "all", sort: "ending", query: "",
    mode: "contains", similar: false, synced: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function icon(name, cls) {
    return '<span class="icon' + (cls ? " " + cls : "") + '">' + (ICONS[name] || "") + "</span>";
  }

  /* paint static [data-icon] slots */
  document.querySelectorAll("[data-icon]").forEach(function (el) {
    el.innerHTML = ICONS[el.getAttribute("data-icon")] || "";
  });

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "toast on" + (isErr ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = "toast"; }, 3600);
  }

  /* ---------- API ---------- */
  function api(path, opts) {
    opts = opts || {};
    var attempt = function (i) {
      if (i >= API_BASES.length) return Promise.reject(new Error("api_unreachable"));
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || 10000) : null;
      return fetch(API_BASES[i] + path, {
        signal: ctrl ? ctrl.signal : undefined,
        method: opts.method || "GET",
        headers: opts.body ? { "Content-Type": "application/json" } : undefined,
        body: opts.body ? JSON.stringify(opts.body) : undefined
      }).then(function (res) {
        if (timer) clearTimeout(timer);
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            var err = new Error(data && data.error ? data.error : "http_" + res.status);
            err.data = data;
            /* A real API answer (e.g. free_limit) is final — only network /
               gateway failures fall through to the next base. */
            if (res.status < 500) throw err;
            return attempt(i + 1).catch(function () { throw err; });
          }
          return data;
        });
      }).catch(function (err) {
        if (timer) clearTimeout(timer);
        if (err && err.data) throw err;
        if (i + 1 < API_BASES.length) return attempt(i + 1);
        throw err;
      });
    };
    return attempt(0);
  }

  /* ---------- feed ---------- */
  function visibleFeed() {
    var items = state.feed.slice();
    if (state.filter !== "all") {
      items = items.filter(function (it) { return it.status === state.filter; });
    }
    if (state.query) {
      var q = H.normalizeName(state.query);
      items = items.filter(function (it) { return H.normalizeName(it.name).indexOf(q) !== -1; });
    }
    var price = function (it) { return it.price == null ? Infinity : Number(it.price); };
    var end = function (it) {
      var t = it.auction_end ? Date.parse(it.auction_end) : NaN;
      return isNaN(t) ? Infinity : t;
    };
    var changed = function (it) {
      var t = it.changed_at ? Date.parse(it.changed_at) : NaN;
      return isNaN(t) ? 0 : t;
    };
    if (state.sort === "priceAsc") items.sort(function (a, b) { return price(a) - price(b); });
    else if (state.sort === "priceDesc") items.sort(function (a, b) {
      return (b.price == null ? -1 : Number(b.price)) - (a.price == null ? -1 : Number(a.price));
    });
    else if (state.sort === "recent") items.sort(function (a, b) { return changed(b) - changed(a); });
    else items.sort(function (a, b) { return end(a) - end(b) || changed(b) - changed(a); });
    return items;
  }

  function renderFeed() {
    var list = $("feedList");
    var status = $("feedStatus");
    if (state.feedError) {
      $("feedBanner").className = "feed-banner";
      status.innerHTML = icon("clock") + "<span>Could not reach the NameRadar API.</span>";
      list.innerHTML =
        '<div class="state">' + icon("radar") +
        "<strong>The radar could not reach the feed</strong>" +
        "The API did not answer just now. Nothing is shown rather than stale or made-up listings." +
        '<br><button class="btn" id="feedRetry" type="button">' + icon("refresh") + "Try again</button></div>";
      $("feedRetry").addEventListener("click", loadFeed);
      return;
    }
    if (!state.feedLoaded) return; /* skeletons stay */
    var banner = $("feedBanner");
    if (state.feedStale) {
      var since = state.fetchedAt
        ? H.formatDateTime(state.fetchedAt) + " (" + H.timeAgo(state.fetchedAt) + ")" : "earlier";
      banner.innerHTML = icon("clock") + "<span><b>Feed delayed.</b> The listing source is not " +
        "answering right now, so these are the last known listings from " + esc(since) +
        ". Prices may have moved and some auctions may have ended — verify on Fragment. " +
        "Exact-name watches are still checked directly; keyword and similar-name watches " +
        "wait until the feed recovers.</span>";
      banner.className = "feed-banner on";
    } else {
      banner.innerHTML = "";
      banner.className = "feed-banner";
    }
    var when = state.fetchedAt ? " · updated " + H.timeAgo(state.fetchedAt) : "";
    status.innerHTML = icon("clock") + "<span>" + state.feed.length +
      (state.feed.length === 1 ? " listing" : " listings") +
      (state.feedStale ? " · feed delayed, last updated " +
          esc(state.fetchedAt ? H.formatDateTime(state.fetchedAt) : "unknown")
        : " · checked every ~10 min" + esc(when)) +
      (state.endedHidden ? " · " + state.endedHidden + " ended auction(s) hidden" : "") +
      "</span>";

    var items = visibleFeed();
    if (!items.length) {
      list.innerHTML =
        '<div class="state">' + icon("search") +
        "<strong>" + (state.feed.length ? "No listings match that view" : "No listings in the latest sweep") + "</strong>" +
        (state.feed.length
          ? "Try a different filter or search."
          : "The last check found no new auctions or sales. Set a watch and NameRadar will alert you when one appears.") +
        "</div>";
      return;
    }
    list.innerHTML = items.map(function (it) {
      var isAuction = it.status === "auction";
      var ended = H.isEnded(it);
      var cd = isAuction ? H.formatCountdown(it.auction_end) : "";
      var changed = it.changed_at ? H.timeAgo(it.changed_at) : "";
      return '<a class="feed-item' + (ended ? " ended" : "") + '" href="' + esc(H.fragmentUrl(it.name)) + '" target="_blank" rel="noopener">' +
        '<div class="feed-main">' +
          '<div class="feed-name"><span class="at">@</span>' + esc(H.normalizeName(it.name)) + "</div>" +
          '<div class="feed-meta">' +
            (cd ? '<span class="cd" data-countdown="' + esc(it.auction_end) + '">' + esc(cd) + "</span>" : "") +
            (changed ? "<span>changed " + esc(changed) + "</span>" : "") +
            "<span>" + H.normalizeName(it.name).length + " chars</span>" +
          "</div>" +
        "</div>" +
        '<div class="feed-side">' +
          '<div class="feed-price' + (it.price == null ? " unknown" : "") + '">' + esc(H.formatTon(it.price)) + "</div>" +
          '<span class="badge ' + (ended ? "ended" : isAuction ? "auction" : "sale") + '">' +
            icon(ended ? "clock" : isAuction ? "gavel" : "tag") +
            (ended ? "Ended" : isAuction ? "Auction" : "For sale") + "</span>" +
        "</div>" + icon("external", "ext") +
      "</a>";
    }).join("");
  }

  function applyFeed(data) {
    var fs = H.feedState(data);
    state.feed = Array.isArray(data.items) ? data.items : [];
    state.fetchedAt = data.fetchedAt || null;
    state.feedStale = fs.stale;
    state.feedStaleError = fs.error;
    state.endedHidden = Number(data.endedHidden) || 0;
    state.feedError = false;
    state.feedLoaded = true;
  }
  function loadCachedFeed() {
    try {
      var raw = JSON.parse(localStorage.getItem(FEED_LS_KEY) || "null");
      if (raw && Array.isArray(raw.items) && raw.items.length) {
        /* Instant render from last good feed; freshness judged honestly
           by fetchedAt, then revalidated in the background. */
        applyFeed(raw);
        return true;
      }
    } catch (e) { /* private mode / corrupt cache */ }
    return false;
  }
  function saveCachedFeed(data) {
    try {
      if (data && Array.isArray(data.items) && data.items.length)
        localStorage.setItem(FEED_LS_KEY, JSON.stringify(data));
    } catch (e) { /* storage full / private mode */ }
  }

  function loadFeed() {
    var btn = $("refreshBtn");
    btn.disabled = true;
    btn.classList.add("spinning");
    return api("/api/feed", { timeoutMs: 9000 }).then(function (data) {
      if (data && data.ok === false && !state.feed.length) throw new Error("feed_down");
      applyFeed(data);
      saveCachedFeed(data);
    }).catch(function () {
      /* Keep showing last known listings (marked stale) rather than
         blanking the feed; only hard-error when we have nothing. */
      if (state.feed.length) {
        state.feedStale = true;
        state.feedLoaded = true;
      } else {
        state.feedError = true;
        state.feedLoaded = true;
      }
    }).then(function () {
      btn.disabled = false;
      btn.classList.remove("spinning");
      renderFeed();
      renderPreview();
      renderWatches();
    });
  }

  /* keep countdowns honest without a full re-render */
  setInterval(function () {
    document.querySelectorAll("[data-countdown]").forEach(function (el) {
      el.textContent = H.formatCountdown(el.getAttribute("data-countdown"));
    });
  }, 30000);

  /* ---------- watches ---------- */
  function loadLocalWatches() {
    try {
      var raw = JSON.parse(localStorage.getItem(LS_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }
  function saveLocalWatches() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state.watches)); } catch (e) { /* private mode */ }
  }

  function watchLimit() {
    if (!inTelegram) return LOCAL_LIMIT;
    return state.pro ? PRO_LIMIT : FREE_LIMIT;
  }

  function renderWatches() {
    var list = $("watchList");
    var count = $("watchCount");
    if (inTelegram && state.synced) {
      count.textContent = state.watches.length + " of " + watchLimit() + " watches · " +
        (state.pro ? "Pro — alerts at the next check" : "Free — alerts delayed 6 hours") +
        (state.pendingCount ? " · " + state.pendingCount + " alert(s) queued" : "");
    } else if (inTelegram) {
      count.textContent = "Could not sync with the bot just now — showing watches saved on this device.";
    } else {
      count.textContent = state.watches.length + " watch(es) saved on this device. " +
        "Open NameRadar inside Telegram to sync them and switch alerts on.";
    }
    if (!state.watches.length) {
      list.innerHTML =
        '<div class="state">' + icon("eye") +
        "<strong>No watches yet</strong>" +
        "Build your first watch above — a keyword is all it takes." +
        "</div>";
      return;
    }
    list.innerHTML = state.watches.map(function (w, i) {
      var hits = state.feed.filter(function (it) { return H.matchesWatch(it, w); }).length;
      return '<div class="watch-item">' +
        '<div class="watch-main">' +
          '<div class="watch-kw"><span style="color:var(--faint)">@</span>' + esc(H.normalizeName(w.keyword)) + "</div>" +
          '<div class="watch-desc">' + esc(H.describeWatch(w)) + "</div>" +
          (state.feedLoaded && !state.feedError
            ? '<div class="watch-hit">' + (hits
                ? hits + (hits === 1 ? " match" : " matches") + (state.feedStale ? " in the last known feed" : " in the current feed")
                : (state.feedStale ? "No match in the last known feed yet" : "No match in the current feed yet")) + "</div>"
            : "") +
        "</div>" +
        '<button class="del-btn" type="button" data-del="' + i + '" aria-label="Delete watch for ' +
          esc(H.normalizeName(w.keyword)) + '">' + icon("trash") + "</button>" +
      "</div>";
    }).join("");
    list.querySelectorAll("[data-del]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        deleteWatch(state.watches[Number(btn.getAttribute("data-del"))]);
      });
    });
  }

  function deleteWatch(w) {
    if (!w) return;
    if (inTelegram && state.synced && w.id != null) {
      api("/api/watch/delete", { method: "POST", body: { initData: initData, id: w.id } })
        .then(function (data) {
          if (Array.isArray(data.watches)) state.watches = data.watches;
          else state.watches = state.watches.filter(function (x) { return x !== w; });
          renderWatches();
          toast("Watch deleted.");
        })
        .catch(function () { toast("Could not delete that watch. Try again.", true); });
    } else {
      state.watches = state.watches.filter(function (x) { return x !== w; });
      saveLocalWatches();
      renderWatches();
      toast("Watch deleted.");
    }
  }

  function currentFormWatch() {
    return H.validateWatch({
      keyword: $("kwInput").value,
      mode: state.mode,
      minLen: $("minLen").value,
      maxLen: $("maxLen").value,
      maxTon: $("maxTon").value,
      similar: state.similar
    });
  }

  function renderPreview() {
    var head = $("previewHead"), names = $("previewNames");
    var kw = H.normalizeName($("kwInput").value);
    if (!kw) {
      head.textContent = state.feedStale ? "Preview against the last known feed (delayed)" : "Preview against the current feed";
      names.textContent = "Type a keyword to see what would match right now.";
      return;
    }
    var v = currentFormWatch();
    if (!v.ok) {
      head.textContent = "Preview paused";
      names.textContent = v.errors[0];
      return;
    }
    if (!state.feedLoaded || state.feedError) {
      head.textContent = "Preview unavailable";
      names.textContent = "The feed could not load, so there is nothing to preview against yet. Your watch rules are still valid.";
      return;
    }
    var hits = state.feed.filter(function (it) { return H.matchesWatch(it, v.watch); });
    head.textContent = hits.length
      ? hits.length + (hits.length === 1 ? " match" : " matches") + (state.feedStale ? " in the last known feed" : " in the current feed")
      : (state.feedStale ? "No matches in the last known feed" : "No matches in the current feed");
    names.innerHTML = hits.length
      ? hits.slice(0, 5).map(function (it) {
          return "<b>@" + esc(H.normalizeName(it.name)) + "</b> (" + esc(H.formatTon(it.price)) + ")";
        }).join(" · ") + (hits.length > 5 ? " · and " + (hits.length - 5) + " more" : "")
      : "That is fine — the watch exists for names that have not appeared yet. " +
        esc(H.describeWatch(v.watch)) + ".";
  }

  function addWatch() {
    var v = currentFormWatch();
    var err = $("formError");
    if (!v.ok) {
      err.textContent = v.errors.join(" ");
      err.className = "form-error on";
      return;
    }
    err.className = "form-error";
    var btn = $("addWatchBtn");
    btn.disabled = true;
    var done = function () { btn.disabled = false; };

    if (inTelegram && state.synced) {
      api("/api/watch/add", { method: "POST", body: { initData: initData, watch: v.watch } })
        .then(function (data) {
          if (Array.isArray(data.watches)) state.watches = data.watches;
          renderWatches();
          toast("Watch added — alerts are on in Telegram.");
          document.getElementById("watches").scrollIntoView({ behavior: "smooth" });
        })
        .catch(function (e) {
          if (e && e.message === "free_limit") {
            toast("Free includes 1 watch. Upgrade to Pro for up to 50.", true);
            document.getElementById("plans").scrollIntoView({ behavior: "smooth" });
          } else {
            toast("Could not add that watch. Try again.", true);
          }
        })
        .then(done, done);
    } else {
      if (state.watches.length >= LOCAL_LIMIT) {
        toast("That is the maximum of " + LOCAL_LIMIT + " watches on this device.", true);
        done();
        return;
      }
      var local = Object.assign({ id: "local-" + Date.now() }, v.watch);
      state.watches.push(local);
      saveLocalWatches();
      renderWatches();
      toast(inTelegram
        ? "Saved on this device — sync will retry next open."
        : "Watch saved on this device. Open @NamesRadarBot in Telegram to switch alerts on.");
      document.getElementById("watches").scrollIntoView({ behavior: "smooth" });
      done();
    }
  }

  /* ---------- pro ---------- */
  function renderPro() {
    var badge = $("proBadge");
    if (state.pro) {
      badge.className = "pro-badge on";
      $("proBadgeText").textContent = state.proUntil
        ? "Pro until " + new Date(state.proUntil).toLocaleDateString()
        : "Pro";
      $("upgradeBtn").innerHTML = icon("star") + "Extend Pro — 100 Stars / 30 days";
    } else {
      badge.className = "pro-badge";
    }
    if (!inTelegram) {
      $("upgradeNote").textContent =
        "Pro is paid with Telegram Stars, so upgrading happens inside Telegram. " +
        "Open @NamesRadarBot there — browsing and the watch builder work here, but alerts need the bot.";
      $("builderNoteText").textContent =
        "You are browsing outside Telegram: watches save on this device only. " +
        "Open @NamesRadarBot in Telegram to sync them and switch alerts on.";
    }
  }

  function upgrade() {
    if (!inTelegram) {
      toast("Open @NamesRadarBot inside Telegram to upgrade with Stars.", true);
      return;
    }
    var btn = $("upgradeBtn");
    btn.disabled = true;
    api("/api/pro/invoice", { method: "POST", body: { initData: initData } })
      .then(function (data) {
        if (!data.link) throw new Error("no_link");
        if (tg && tg.openInvoice) {
          tg.openInvoice(data.link, function (status) {
            btn.disabled = false;
            if (status === "paid") {
              toast("Pro is on. Alerts now land at the next check.");
              syncState();
            } else if (status === "cancelled") {
              toast("Payment cancelled — nothing was charged.");
            } else if (status === "failed") {
              toast("Payment failed — nothing was charged.", true);
            }
          });
        } else {
          window.open(data.link, "_blank", "noopener");
          btn.disabled = false;
        }
      })
      .catch(function () {
        btn.disabled = false;
        toast("Could not create the Stars invoice. Try again.", true);
      });
  }

  /* ---------- state sync ---------- */
  function syncState() {
    if (!inTelegram) {
      state.watches = loadLocalWatches();
      renderPro();
      renderWatches();
      return Promise.resolve();
    }
    return api("/api/state", { method: "POST", body: { initData: initData } })
      .then(function (data) {
        state.pro = !!data.pro;
        state.proUntil = data.proUntil || null;
        state.pendingCount = data.pendingCount || 0;
        if (Array.isArray(data.watches)) state.watches = data.watches;
        state.synced = true;
      })
      .catch(function () {
        state.synced = false;
        state.watches = loadLocalWatches();
      })
      .then(function () {
        renderPro();
        renderWatches();
      });
  }

  /* ---------- wiring ---------- */
  function segWire(id, attr, cb) {
    var seg = $(id);
    seg.querySelectorAll("button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        seg.querySelectorAll("button").forEach(function (b) {
          b.setAttribute("aria-checked", b === btn ? "true" : "false");
        });
        cb(btn.getAttribute(attr));
      });
    });
  }
  segWire("feedFilter", "data-filter", function (v) { state.filter = v; renderFeed(); });
  segWire("modeSeg", "data-mode", function (v) { state.mode = v; renderPreview(); });

  $("feedSearch").addEventListener("input", function (e) {
    state.query = e.target.value;
    renderFeed();
  });
  $("feedSort").addEventListener("change", function (e) {
    state.sort = e.target.value;
    renderFeed();
  });
  $("refreshBtn").addEventListener("click", loadFeed);
  ["kwInput", "minLen", "maxLen", "maxTon"].forEach(function (id) {
    $(id).addEventListener("input", renderPreview);
  });
  $("similarToggle").addEventListener("click", function () {
    state.similar = !state.similar;
    this.setAttribute("aria-checked", state.similar ? "true" : "false");
    renderPreview();
  });
  $("addWatchBtn").addEventListener("click", addWatch);
  $("upgradeBtn").addEventListener("click", upgrade);

  /* Fragment links: keep the Mini App alive in Telegram. */
  document.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest("a.feed-item") : null;
    if (a && tg && tg.openLink) {
      e.preventDefault();
      tg.openLink(a.href);
    }
  });

  if (tg) {
    try { tg.ready(); tg.expand(); } catch (e) { /* older clients */ }
  }
  renderPro();
  syncState();
  if (loadCachedFeed()) { renderFeed(); renderPreview(); }
  loadFeed();

  if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
    navigator.serviceWorker.register("sw.js").catch(function () { /* offline shell is a bonus */ });
  }
})();
