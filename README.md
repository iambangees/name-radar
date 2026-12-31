# NameRadar

**Live:** https://iambangees.github.io/name-radar/ · **Bot:** [@NamesRadarBot](https://t.me/NamesRadarBot)

Never refresh Fragment again. NameRadar watches Telegram username auctions
and fixed-price listings around the clock and alerts you in Telegram the
moment a name matching your pattern appears — so you can binge while the
bot hunts.

## How it works

1. **Set a watch** — a keyword with contains / starts-with / ends-with /
   exact matching, a length range, a maximum price in TON, and optional
   similar-name matching (near spellings and digit/underscore variants).
2. **NameRadar checks the market every ~10 minutes** — new listings,
   price drops of 10% or more, and auctions ending within 2 hours.
3. **You get a Telegram alert** with the name, status, price, time left,
   why it matched, and a direct link to the Fragment listing.

## Plans

| | Free | Pro |
|---|---|---|
| Watches | 1 | Up to 50 |
| Alerts | Delayed 6 hours | On the next check |
| Price | — | 100 Telegram Stars / 30 days |

## Data source

Listing data comes from the public [apiton](https://apiton.org) API, an
on-chain indexer of the Telegram username NFT collection on TON. Prices
are read from each item's auction or sale contract (or its Fragment
listing) and are shown with their source. Fragment itself offers no
public API. If the catalog feed is delayed, exact-name watches are
still checked directly one by one; keyword and similar-name watches
wait for the catalog, and the bot and site say so. Always verify price and status on Fragment before bidding —
auctions move fast and a check is a snapshot, not a guarantee.

## Tech

- `site/` — Mini App + web app (vanilla JS, PWA, no build step)
- `bot/` — Telegram bot + alert engine (Cloudflare Worker, KV storage,
  cron polling, Telegram Stars subscriptions)
- `proxy/` — edge relay for networks that cannot reach `*.workers.dev`

## Run locally

```sh
# site
cd site && python3 -m http.server 8000
# tests
node test-unit.js
node bot/test-bot.js
node test-browser.js
```

## Limits, honestly

- Checks run about every 10 minutes, not in real time.
- The catalog is an index of the market, refreshed in the background;
  a brand-new listing can take a cycle to appear.
- NameRadar alerts and links out — bidding and buying happen on Fragment
  with your own wallet. It never touches funds or keys.
