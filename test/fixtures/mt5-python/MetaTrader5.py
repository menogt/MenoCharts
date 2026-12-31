"""Stand-in for the MetaTrader5 package. MT5_STATE names a JSON file the test changes:
{"open": is MetaTrader running, "connected": to the broker, "history": bars downloaded so far}"""
import json
import os
import time
from types import SimpleNamespace

TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_M30 = 1, 5, 15, 30
TIMEFRAME_H1, TIMEFRAME_H4, TIMEFRAME_D1 = 60, 240, 1440
_attached = False


def state():
    while True:
        try:
            with open(os.environ["MT5_STATE"], encoding="utf-8") as file:
                return json.load(file)
        except ValueError:  # being written right now
            time.sleep(0.01)


def _available():
    global _attached
    _attached = _attached and state()["open"]
    return _attached


def initialize():
    global _attached
    if not state()["open"]:
        print("OPENED A CLOSED METATRADER", flush=True)
    _attached = True
    return True


def shutdown():
    pass


def last_error():
    return (0, "")


def terminal_info():
    return SimpleNamespace(company="Py Broker", connected=state()["connected"]) if _available() else None


def symbol_select(symbol, on):
    return _available()


def symbol_info_tick(symbol):
    now = time.time()
    return SimpleNamespace(time=int(now), time_msc=int(now * 1000), bid=100.0, ask=100.2) if _available() else None


def copy_rates_from_pos(symbol, tf, start, count):
    have = min(count, state()["history"]) if _available() else 0
    if not have:
        return None
    last = int(time.time()) // (tf * 60) * (tf * 60)
    bar = {"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "tick_volume": 5}
    return [{"time": last - i * tf * 60, **bar} for i in range(have - 1, -1, -1)]
