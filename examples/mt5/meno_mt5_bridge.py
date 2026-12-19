#!/usr/bin/env python3
"""
Meno Charts — Free Local MetaTrader 5 (MT5) Push Bridge
-------------------------------------------------------
Streams historical OHLC bars and live bid/ask ticks from any local MetaTrader 5
terminal (demo or live) straight into your local Meno Charts server at $0 cost.

Requirements:
    pip install MetaTrader5

Usage:
    python examples/mt5/meno_mt5_bridge.py --symbols XAUUSD,EURUSD --url http://127.0.0.1:3777
Then open MT5:XAUUSD or MT5:EURUSD inside Meno Charts.
"""

import argparse
import json
import sys
import time
import urllib.request

try:
    import MetaTrader5 as mt5
except ImportError:
    print("Install the official MT5 package first: pip install MetaTrader5", file=sys.stderr, flush=True)
    sys.exit(1)

TF_MAP = {
    "1m": mt5.TIMEFRAME_M1,
    "5m": mt5.TIMEFRAME_M5,
    "15m": mt5.TIMEFRAME_M15,
    "30m": mt5.TIMEFRAME_M30,
    "1h": mt5.TIMEFRAME_H1,
    "4h": mt5.TIMEFRAME_H4,
    "1D": mt5.TIMEFRAME_D1,
}


def post_json(url, payload, token=""):
    headers = {"Content-Type": "application/json", "x-qt": "1"}
    if token:
        headers["x-meno-bridge-token"] = token
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read().decode("utf-8"))


def push_history(base_url, symbol, tfs, count, broker, token=""):
    for tf in tfs:
        mt5_tf = TF_MAP.get(tf)
        if not mt5_tf:
            continue
        rates = mt5.copy_rates_from_pos(symbol, mt5_tf, 0, count)
        if rates is None or len(rates) == 0:
            print(f"[warn] No MT5 rates for {symbol} {tf}", flush=True)
            continue
        bars = [
            {
                "time": int(r["time"]),
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "volume": int(r["tick_volume"]),
            }
            for r in rates
        ]
        res = post_json(
            f"{base_url}/api/v1/bridge/bars",
            {"symbol": symbol, "tf": tf, "bars": bars, "broker": broker},
            token=token,
        )
        print(f"[ok] Pushed {res['ingested']} bars -> {res['symbol']} ({tf})", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Push local MT5 bars & ticks into Meno Charts.")
    parser.add_argument("--url", default="http://127.0.0.1:3777", help="Local Meno Charts base URL")
    parser.add_argument("--symbols", default="XAUUSD,XAGUSD,EURUSD", help="Comma-separated MT5 symbols")
    parser.add_argument("--tfs", default="1m,5m,15m,1h,4h,1D", help="Comma-separated timeframes to backfill")
    parser.add_argument("--bars", type=int, default=2000, help="Historical bars per timeframe")
    parser.add_argument("--interval", type=float, default=1.0, help="Live tick poll interval (seconds)")
    parser.add_argument("--token", default="", help="Optional MENO_BRIDGE_TOKEN secret")
    args = parser.parse_args()

    if not mt5.initialize():
        print(f"MT5 initialize() failed: {mt5.last_error()}", file=sys.stderr, flush=True)
        sys.exit(1)

    info = mt5.terminal_info()
    broker = getattr(info, "company", None) or "MT5 Local"
    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    tfs = [t.strip() for t in args.tfs.split(",") if t.strip()]

    print(f"Connected to {broker}. Backfilling {symbols}...", flush=True)
    for sym in symbols:
        mt5.symbol_select(sym, True)
        push_history(args.url, sym, tfs, args.bars, broker, token=args.token)

    print("Streaming live ticks (Ctrl+C to stop)...", flush=True)
    last_ts = {}
    try:
        while True:
            for sym in symbols:
                tick = mt5.symbol_info_tick(sym)
                if not tick or tick.time == last_ts.get(sym):
                    continue
                last_ts[sym] = tick.time
                for tf in ("1m", "5m", "15m", "1h", "4h", "1D"):
                    if tf not in tfs:
                        continue
                    try:
                        post_json(
                            f"{args.url}/api/v1/bridge/tick",
                            {
                                "symbol": sym,
                                "tf": tf,
                                "bid": float(tick.bid),
                                "ask": float(tick.ask),
                                "time": int(tick.time),
                                "broker": broker,
                            },
                            token=args.token,
                        )
                    except Exception as exc:
                        print(f"[warn] Tick push failed for {sym} ({tf}): {exc}", file=sys.stderr, flush=True)
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped MT5 bridge.", flush=True)
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
