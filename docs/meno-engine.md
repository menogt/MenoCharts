# Meno Engine Architecture & API Reference (v1)

`engine/` is Meno Charts' zero-dependency, local-first market-data and persistence engine running on Node.js 22.5+ built-ins (`node:sqlite`, `node:http`, `node:crypto`, and native `WebSocket`).

## Storage Architecture (WAL-mode SQLite)

Data is cleanly split into two SQLite databases inside `DATA_DIR` (default `./data`, or `%LOCALAPPDATA%\Meno Charts` on Windows):

| Database | Purpose | Tables |
| --- | --- | --- |
| `meno-market.db` | Cached & backfilled OHLCV history with strict feed-identity isolation | `feeds`, `candles (PRIMARY KEY (dataset_hash, time) WITHOUT ROWID)`, `route_latest`, `engine_meta` |
| `meno-state.db` | User workspaces, drawings, watchlists, templates, presets, and alerts | `state_kv`, `indicator_templates`, `drawing_presets`, `alerts`, `alert_log`, `state_meta` |

Clearing `meno-market.db` never touches user drawings, workspaces, templates, or alerts. Legacy JSON files (`feed-history-*.json`, `state.json`, `alerts.json`, `alert-log.json`) migrate automatically once on startup.

---

## REST API (`/api/v1/*`)

All write requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the `x-qt: 1` header and same-origin validation.

| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/v1/health` | `GET` | Engine version, SQLite stats (`meno-market.db` + `meno-state.db`), active WebSocket clients/upstreams, provider health, and `demoMode` flag. |
| `/api/v1/candles` | `GET` | Fetch OHLCV bars (`symbol`, `tf`, `limit`, `provider`, `chart=1`, `retry=1`, `extended=1`) plus `session` metadata. Pass `before=<unixSec>&fetch=1` for infinite scroll-back pagination (local SQLite first, then same-feed upstream backfill). |
| `/api/v1/sessions` | `GET` | Deterministic New York session, holiday, and early-close classification for any `symbol` (or `type`) at optional `at=<unixSec>`. |
| `/api/v1/providers` | `GET` | Market routing settings + provider cards with capability & history-limit metadata (`stream`, `volume`, `historyWindow`). |
| `/api/v1/providers/routing` | `PUT` | Update market routing (`forex`, `spotMetals`, `usStocks`, `crypto`, `perpetual`) and/or OANDA credentials. |
| `/api/v1/providers/:id/test` | `POST` | Run live connection probe for provider `:id`. |
| `/api/v1/orderbook` | `GET` | Normalized L2 Depth of Market snapshot (`symbol`, `depth`) for public crypto feeds (Binance spot/futures, Bybit, Coinbase) with spread, spread bps, cumulative depth, and imbalance %. |
| `/api/v1/state` | `GET` / `PUT` | Read user state, or replace whole top-level slices, in `meno-state.db`. |
| `/api/v1/state` | `PATCH` | Save small edits so several open windows don't overwrite each other: `{ ops: [{ path, value \| remove \| order }], workspace }` (format in `public/lib/state-sync.js`). Returns `409` with the current `workspace` if another window has opened a different one. |
| `/api/v1/templates` | `GET` / `POST` | List or save named Indicator Templates (`{ name, indicators }`). |
| `/api/v1/templates/:id` | `DELETE` | Delete a saved Indicator Template. |
| `/api/v1/drawing-presets` | `GET` / `POST` | List or save reusable Drawing Style Presets (`color`, `width`, `lineStyle`, `opacity`, `fillColor`, `fillOpacity`, `textColor`, `fontSize`, `bold`, `extendLeft`, `extendRight`, `levels`, `levelColors`, `fibColorMode`, `fibBackground`). |
| `/api/v1/drawing-presets/:id` | `DELETE` | Delete a saved Drawing Style Preset. |
| `/api/v1/alerts` | `GET` / `POST` | List or create SQLite-backed price/indicator/drawing/watchlist alerts. |
| `/api/v1/alerts/:id` | `PATCH` / `DELETE` | Update or remove an alert. |
| `/api/v1/alerts/log` | `GET` | Alert trigger history (latest 500 events). |
| `/api/v1/alerts/check` | `POST` | Trigger immediate server-side alert evaluation. |
| `/api/v1/backtest/optimize` | `POST` | 1D/2D parameter grid sweep (`{ symbol, tf, strategy, grid, sortBy, maxRuns }`). |
| `/api/v1/backtest/portfolio` | `POST` | Equal-weighted multi-symbol portfolio backtest (`{ symbols, tf, strategy }`) with combined equity curve and per-symbol metrics. |
| `/api/v1/bridge/symbols` | `GET` | List `MT5:*` datasets ingested through the local MetaTrader 5 bridge. |
| `/api/v1/bridge/bars` | `POST` | Push broker OHLC history from local MT5 (`{ symbol, tf, bars, broker, utcOffset? }`) into `meno-market.db` as `MT5:<SYMBOL>`. |
| `/api/v1/bridge/tick` | `POST` | Push live MT5 bid/ask ticks (`{ symbol, tf, bid, ask, time, broker, utcOffset? }`) into SQLite and broadcast over `/api/v1/ws`. |

---

## Multiplexed WebSocket (`/api/v1/ws`)

One zero-dependency RFC 6455 WebSocket per browser tab serves up to 16 simultaneous chart panes with reference-counted upstream collectors (**Binance** spot/futures, **Deriv** spot metals & synthetics, **Biquote** SignalR spot metals):

- **Subscribe:** `{ "type": "subscribe", "key": "pane-1", "symbol": "FX:XAUUSD", "tf": "4h", "provider": "deriv" }`
- **Unsubscribe:** `{ "type": "unsubscribe", "key": "pane-1" }`
- **Server frames:**
  - `{ "type": "subscribed", "key", "streamable", "feed", "session" }`
  - `{ "type": "bar", "key", "feed", "bar": { time, open, high, low, close, volume }, "bid?", "ask?", "closed", "serverTime" }`
  - `{ "type": "status", "key", "state": "live" | "reconnecting" | "polling-fallback" }` (during `polling-fallback` the engine keeps retrying about once a minute)
  - `{ "type": "alert", "event": { ... } }` (broadcast whenever a server-side alert fires)

---

## Free Local MetaTrader 5 Bridge

Send `time` as MetaTrader reports it, in the broker's time zone. Bars are stored that way, so 4h and daily candles
keep the broker's boundaries, and everything the API returns is in UTC. `utcOffset` is how many seconds the
broker's clock is ahead of UTC right now; without it, the offset is worked out from live ticks. Until it is known,
times are returned unconverted. Daily and longer bars keep the broker's date.

Run `examples/mt5/meno_mt5_bridge.py` alongside any local Windows MetaTrader 5 terminal (demo or live):

```bash
pip install MetaTrader5
python examples/mt5/meno_mt5_bridge.py --symbols XAUUSD,XAGUSD,EURUSD --url http://127.0.0.1:3777
```

Then open `MT5:XAUUSD` or `MT5:EURUSD` inside Meno Charts.

---

## Public Demo Mode

Set `MENO_PUBLIC_DEMO=1` to run a safe, read-only public showcase instance:

```bash
MENO_PUBLIC_DEMO=1 HOST=0.0.0.0 PORT=3777 node server.js
```

In Public Demo Mode:
- Host-mutating, credential, shutdown, bridge, and alert write routes return `HTTP 403`.
- Host filesystem paths and private key names are omitted from `/api/health` and `/api/v1/health`.
- Each visitor's layouts, watchlists, and drawings stay isolated in their own browser `localStorage`.
