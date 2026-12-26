# Data source research — 2026-12-26

## Verdict: feasible via apiton public API (proven live)

Fragment.com has **no official public API** and its pages reject scrapers
(HTTP 403 to automated fetch). Unofficial "Fragment APIs" require handing
over Fragment session cookies (`stel_ssid` etc.) and/or wallet seeds —
rejected as unsafe and unreliable for a public product.

**Chosen source: apiton** (https://apiton.org), an on-chain indexer of the
Telegram username / +888 number / .ton domain NFT collections.

- Public API, no key required: `POST https://app.apiton.org/v2.Catalog/List`
  with `{"kind":"username","statuses":["auction","sale"],"sort":"changed","limit":500}`
- Anonymous limits: 1 req/s, 10,000 req/month per IP. A key (via
  @apitonBot `/get_api`) raises quota; paid plans raise rate.
- Item fields: `name`, `status` (auction|sale|not_listed), `price` (TON),
  `price_source` (chain|fragment), `auction_end`, `changed_at`,
  `name_len`, `nft_address`, `owner_address`.
- Filters: `statuses`, `name_len`, `prefix`, sort by price/changed/name.
- `v2.Catalog/Summary` counts; `v2.Catalog/Events` history feed;
  `v2.Nft/Username` live single-item state.

### Live verification (2026-12-26 ~13:25 WAT)

- `Catalog/List` auction+changed returned fresh items (changed_at seconds
  old) with real prices and auction end times.
- `Catalog/Summary`: usernames total 752,863 — **11,863 on auction,
  84,775 for sale**, 656,225 not listed.

### Freshness caveats (from apiton docs)

- Catalog is refreshed in the background under a rate budget; hubs can lag
  the chain. Item pages read live; catalog rows may briefly show a
  previous status.
- Usernames catalog is still being filled in — a large sample of the
  market, not provably all of it.
- Prices: NFT auction state, sale contract, or Fragment listing
  (marked `price_source`).

### Polling budget

One call every 10 minutes = ~4,320 calls/month, inside the anonymous
10,000/month quota. Optional `APITON_KEY` secret raises headroom.

## Alternatives checked

- **fragment.com searchAuctions endpoint** — needs session cookies,
  403s bots, unofficial. Rejected.
- **tonapi / toncenter** — raw chain data; would mean indexing the whole
  username collection and decoding telemint auction state ourselves.
  Possible v2, heavy for v1.
- **Getgems** — NFT marketplace; Fragment usernames trade primarily on
  Fragment, coverage of auction state unclear. Not needed given apiton.
- **Apify fragment scrapers** — paid third-party scraping, cookie-based.
  Rejected.
