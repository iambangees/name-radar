# NameRadar bot — owner setup steps

Bot: [@NamesRadarBot](https://t.me/NamesRadarBot) (created). Repo:
`name-radar` (created, site published). Remaining: Cloudflare KV +
Worker deploy, secrets, webhook, Vercel relay, menu button — steps
3–8 below, in order. Do not deploy the Worker before the KV id is in
`wrangler.toml` (step 3) or it will fail to bind.

## 1. Bot — done

[@NamesRadarBot](https://t.me/NamesRadarBot) created in BotFather
(`@NameRadarBot` was taken). Keep the token for step 6 — it goes into
Cloudflare secrets only, never chat, never committed.

## 2. GitHub repo — done

`name-radar` created; site live at
https://iambangees.github.io/name-radar/ (main + gh-pages pushed).

## 3. Create the Cloudflare KV namespace

1. Cloudflare dashboard → Workers & Pages → KV → Create namespace,
   name it `name-radar`.
2. Copy the namespace ID and paste it into `wrangler.toml`, replacing
   `REPLACE_WITH_KV_ID` (binding name stays `RADAR_KV`), then commit +
   push `main` BEFORE creating the Worker in step 5 — Workers Builds
   deploys what's on GitHub, placeholder included.

## 4. Add the repo to the Cloudflare GitHub App

1. github.com/settings/installations → Cloudflare Workers and Pages →
   Configure.
2. Under "Only select repositories", add `name-radar`. Without this,
   pushes silently don't auto-deploy.

## 5. Create the Worker with Workers Builds (Git-connected)

1. Cloudflare dashboard → Workers & Pages → Create → Workers →
   Import a repository → pick `name-radar`.
2. Worker name: `name-radar-bot` (must match `wrangler.toml` — the
   Mini App relay in step 8 points at
   `https://name-radar-bot.iambangees.workers.dev`).
3. Deploy. From then on, every push to `main` auto-deploys. Never
   hand-paste `bot/worker.js` into the dashboard editor.

## 6. Set the Worker secrets

Worker → Settings → Variables and Secrets → add as **Secret**:

- `BOT_TOKEN` — the BotFather token from step 1.
- `SETUP_KEY` — any long random string you invent (used once in step 7).
- `WEBHOOK_SECRET` — any long random string you invent.
- `APITON_KEY` — **optional**. Listings come from the apiton public API;
  anonymous use allows 1 request/sec and 10k/month, and the bot polls
  once every 10 minutes (~4.3k/month), so it works without a key. For a
  higher limit, message [@apitonBot](https://t.me/apitonBot), send
  `/get_api`, and paste the key here.

## 7. Register the webhook

Open in a browser (replace the key):

```
https://name-radar-bot.iambangees.workers.dev/setup?key=<your SETUP_KEY>
```

It should reply "Setup complete. Webhook: ok. Commands: ok. KV bound: yes".
Then open the bot in Telegram and send `/start`, then a test watch, e.g.
`/watch crypto starts max 50 similar`, and `/mywatches` to confirm.

## 8. Mini App menu button + Vercel relay

1. BotFather → `/mybots` → your bot → Bot Settings → Menu Button →
   set the URL to `https://iambangees.github.io/name-radar/`
   (button text: `NameRadar`).
2. Vercel → Add New Project → import the `name-radar` repo → set
   **Root Directory** to `proxy/` and **Project Name** to
   `name-radar-api` (so the URL is `name-radar-api.vercel.app`, which
   the Mini App already points at) → Deploy. This relay forwards
   `/api/*` to the Worker for networks that can't reach `workers.dev`
   from Telegram's WebView. If Vercel assigns a different URL, update
   the API base in `site/app.js` and republish.

## 9. Repo About link

GitHub repo page → About gear → Description: "Telegram username
auction tracker — alerts when a name you want lists on Fragment";
Website: `https://iambangees.github.io/name-radar/`.

## Quick checks after setup

- `https://name-radar-bot.iambangees.workers.dev/` — health line.
- `https://name-radar-bot.iambangees.workers.dev/api/feed` — latest
  changed usernames from apiton (JSON).
- `/pro` in the bot should open a 100 Stars invoice.
