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

You can leave it running. History is sent again whenever Meno Charts or MetaTrader was closed or MetaTrader
lost its connection, so gaps fill themselves. Times are sent as MetaTrader reports them, in the broker's time
zone; Meno Charts works out the difference from UTC from the live ticks.
"""

import argparse
import json
import subprocess
import sys
import time
import urllib.error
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
TOPUP_BARS = 3  # sent each minute: the bars that just closed, and the current one
RETRY_SECONDS = 5
REFUSED_SECONDS = 30  # Meno Charts answered with an error: no hurry
HISTORY_TRIES = 30  # MetaTrader downloads history when it is first asked for, which can take a while


class Unreachable(Exception):
    """Meno Charts did not answer. Whatever happens until it does is missing there."""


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
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        # An answer, but not the one we want: a bad symbol or token. Trying again won't help.
        raise RuntimeError(f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:200]}") from exc
    except OSError as exc:
        raise Unreachable(str(exc)) from exc


def read_bars(symbol, tf, count):
    """The latest bars of one timeframe, as far as MetaTrader has them."""
    rates = mt5.copy_rates_from_pos(symbol, TF_MAP[tf], 0, count)
    if rates is None:
        return []
    return [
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


def push_bars(base_url, symbol, tf, bars, broker, token=""):
    if bars:
        post_json(
            f"{base_url}/api/v1/bridge/bars",
            {"symbol": symbol, "tf": tf, "bars": bars, "broker": broker},
            token=token,
        )


class History:
    """The history that still has to be sent, per symbol and timeframe."""

    def __init__(self, symbols, tfs):
        self.keys = [(symbol, tf) for symbol in symbols for tf in tfs]
        self.warned = set()
        self.request()

    def request(self):
        """Everything has to be sent, for the first time or again after a gap."""
        self.due = {key: {"tries": 0, "sent": 0, "not_before": 0.0} for key in self.keys}

    def warn(self, key, text):
        if key not in self.warned:
            self.warned.add(key)
            print(f"[warn] {text}", file=sys.stderr, flush=True)

    def push(self, base_url, count, broker, token=""):
        """Send what MetaTrader has by now. What it is still downloading stays due."""
        for key in list(self.due):
            symbol, tf = key
            state = self.due[key]
            if time.monotonic() < state["not_before"]:
                continue
            bars = read_bars(symbol, tf, count)
            if len(bars) > state["sent"]:
                try:
                    push_bars(base_url, symbol, tf, bars, broker, token=token)
                except RuntimeError as exc:
                    self.warn(key, f"Meno Charts refused {symbol} ({tf}): {exc}")
                    state["not_before"] = time.monotonic() + REFUSED_SECONDS
                    continue
                state["sent"] = len(bars)
                print(f"[ok] Pushed {len(bars)} bars -> MT5:{symbol} ({tf})", flush=True)
            state["tries"] += 1
            if len(bars) >= count or (bars and state["tries"] >= HISTORY_TRIES):
                del self.due[key]
            elif state["tries"] >= HISTORY_TRIES:
                self.warn(key, f"MetaTrader has no {tf} bars for {symbol}. Is the symbol's name right? Still trying.")
                state["not_before"] = time.monotonic() + REFUSED_SECONDS
        if not self.due:
            print("Streaming live ticks (Ctrl+C to stop)...", flush=True)


def terminal_running():
    """Whether a MetaTrader 5 window is open. Asking the package itself would open a closed one."""
    try:
        out = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq terminal64.exe", "/FO", "CSV", "/NH"],
            capture_output=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return b"terminal64.exe" in out.lower()


def push_tick(base_url, symbol, tfs, tick, broker, token=""):
    for tf in tfs:
        post_json(
            f"{base_url}/api/v1/bridge/tick",
            {
                "symbol": symbol,
                "tf": tf,
                "bid": float(tick.bid),
                "ask": float(tick.ask),
                "time": int(tick.time),
                "broker": broker,
            },
            token=token,
        )


def main():
    parser = argparse.ArgumentParser(description="Push local MT5 bars & ticks into Meno Charts.")
    parser.add_argument("--url", default="http://127.0.0.1:3777", help="Local Meno Charts base URL")
    parser.add_argument("--symbols", default="XAUUSD,XAGUSD,EURUSD", help="Comma-separated MT5 symbols")
    parser.add_argument("--tfs", default="1m,5m,15m,1h,4h,1D", help="Comma-separated timeframes to send")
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
    for tf in [t for t in tfs if t not in TF_MAP]:
        print(f"[warn] Skipping timeframe {tf}: use {', '.join(TF_MAP)}", file=sys.stderr, flush=True)
    tfs = [t for t in tfs if t in TF_MAP]

    print(f"Connected to {broker}. Sending {symbols}...", flush=True)
    for sym in symbols:
        mt5.symbol_select(sym, True)

    history = History(symbols, tfs)
    last_tick = {}
    last_minute = None
    connected = True
    closed = False
    reachable = True
    warned = set()
    try:
        while True:
            try:
                info = mt5.terminal_info()
                if info is None:
                    if not closed:
                        print("MetaTrader was closed. Waiting until it is open again...", flush=True)
                    closed, connected = True, False
                    if not (terminal_running() and mt5.initialize()):
                        time.sleep(RETRY_SECONDS)
                        continue
                    for sym in symbols:
                        mt5.symbol_select(sym, True)
                    continue
                closed = False
                now_connected = bool(getattr(info, "connected", True))
                if now_connected and not connected:
                    print("MetaTrader is connected again. Filling in missed bars...", flush=True)
                    time.sleep(RETRY_SECONDS)  # they are being downloaded now
                    broker = getattr(info, "company", None) or broker
                    history.request()
                connected = now_connected

                if history.due:
                    history.push(args.url, args.bars, broker, token=args.token)

                # Candles built from polled ticks can miss a high or low: replace them with the broker's own.
                minute = int(time.time() // 60)
                top_up = last_minute is not None and minute != last_minute
                last_minute = minute
                for sym in symbols:
                    try:
                        if top_up:
                            for tf in tfs:
                                push_bars(args.url, sym, tf, read_bars(sym, tf, TOPUP_BARS), broker, token=args.token)
                        tick = mt5.symbol_info_tick(sym)
                        if not tick or tick.bid <= 0 or tick.time_msc == last_tick.get(sym):
                            continue
                        push_tick(args.url, sym, tfs, tick, broker, token=args.token)
                        last_tick[sym] = tick.time_msc
                    except RuntimeError as exc:
                        if sym not in warned:
                            warned.add(sym)
                            print(f"[warn] Meno Charts refused {sym}: {exc}", file=sys.stderr, flush=True)
                if not reachable:
                    reachable = True
                    print("Connected to Meno Charts again.", flush=True)
                time.sleep(args.interval)
            except Unreachable as exc:
                if reachable:
                    reachable = False
                    print(f"[warn] Can't reach Meno Charts at {args.url} ({exc}). Retrying.", file=sys.stderr, flush=True)
                history.request()
                time.sleep(RETRY_SECONDS)
    except KeyboardInterrupt:
        print("\nStopped MT5 bridge.", flush=True)
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
