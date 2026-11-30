# Simple Money proxy

Node server that holds `TIINGO_API_KEY` and serves indicative Tiingo prices to the Simple Money app. The key stays here. It is not in the app.

`GET /health` returns `{"ok":true}`.

## Render

- Root directory: `.`
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
- Environment: `TIINGO_API_KEY` (secret). Do not commit a `.env` or a key. Copy `.env.example` only as a template.

Optional: `PROXY_TOKEN` if you want a shared gate. Render sets `PORT`.
