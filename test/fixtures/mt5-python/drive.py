"""Runs the real bridge script with the stand-in package and short waits."""
import os
import sys

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.environ["BRIDGE_DIR"]]
import MetaTrader5  # noqa: E402
import meno_mt5_bridge as bridge  # noqa: E402

bridge.RETRY_SECONDS = 0.2
bridge.REFUSED_SECONDS = 0.5
bridge.terminal_running = lambda: MetaTrader5.state()["open"]
bridge.main()
