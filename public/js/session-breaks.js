// Lightweight Charts primitive for vertical Session Breaks (Daily / Asia-London-NY)
// and US-stock Extended Trading Hours (pre/post-market) background shading.

import { isIntraday, parseTf } from "../lib/series.js";
import { marketSession } from "../lib/feed-identity.js";

const SESSION_OPENS = [
  { hourUtc: 0, label: "Asia", color: "rgba(41, 98, 255, 0.35)" },
  { hourUtc: 8, label: "London", color: "rgba(247, 147, 26, 0.35)" },
  { hourUtc: 13, label: "NY", color: "rgba(8, 153, 129, 0.35)" },
];

export class SessionBreaksPrimitive {
  constructor(pane) {
    this.pane = pane;
    this.requestUpdate = null;
    this._view = {
      zOrder: () => "bottom",
      renderer: () => ({
        draw: (target) =>
          target.useMediaCoordinateSpace(({ context, mediaSize }) =>
            this.draw(context, mediaSize),
          ),
      }),
    };
  }

  attached({ requestUpdate }) {
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.requestUpdate = null;
  }

  updateAllViews() {}
  paneViews() { return [this._view]; }
  update() { this.requestUpdate?.(); }

  draw(ctx, size) {
    const pane = this.pane;
    const bars = pane?.shown;
    if (!bars?.length || !isIntraday(pane.cfg?.tf)) return;
    const mode = pane.app?.settings?.sessionBreaks || "off";
    const showEth = Boolean(pane.app?.settings?.extendedHours && pane.cfg?.symbol?.startsWith("US:"));
    if (mode === "off" && !showEth) return;

    const range = pane.chart?.timeScale().getVisibleLogicalRange();
    const startIdx = Math.max(0, Math.floor((range?.from ?? 0) - 1));
    const endIdx = Math.min(bars.length - 1, Math.ceil((range?.to ?? bars.length - 1) + 1));
    const tfSec = parseTf(pane.cfg.tf).seconds;

    ctx.save();
    try {
      // 1. Extended trading hours background shading (US stocks outside 09:30-16:00 ET)
      if (showEth) {
        const barStepPx =
          endIdx > startIdx
            ? Math.max(2, Math.abs((pane.timeToX(bars[endIdx].time) ?? 0) - (pane.timeToX(bars[startIdx].time) ?? 0)) / (endIdx - startIdx))
            : 6;
        ctx.fillStyle = "rgba(41, 98, 255, 0.06)";
        for (let i = startIdx; i <= endIdx; i++) {
          const s = marketSession("stock", bars[i].time);
          if (s.state === "pre-market" || s.state === "post-market") {
            const x = pane.timeToX(bars[i].time);
            if (!Number.isFinite(x)) continue;
            ctx.fillRect(x - barStepPx / 2, 0, barStepPx, size.height);
          }
        }
      }

      // 2. Vertical session break dividers
      if (mode !== "off") {
        ctx.lineWidth = 1;
        ctx.font = "10px Segoe UI, sans-serif";
        ctx.textBaseline = "top";
        for (let i = Math.max(1, startIdx); i <= endIdx; i++) {
          const prev = bars[i - 1].time;
          const cur = bars[i].time;
          const x = pane.timeToX(cur);
          if (!Number.isFinite(x) || x < -10 || x > size.width + 10) continue;

          if (mode === "daily") {
            const prevDay = Math.floor(prev / 86400);
            const curDay = Math.floor(cur / 86400);
            if (curDay !== prevDay) {
              ctx.strokeStyle = "rgba(120, 123, 134, 0.28)";
              ctx.setLineDash([4, 4]);
              ctx.beginPath();
              ctx.moveTo(x, 0);
              ctx.lineTo(x, size.height);
              ctx.stroke();
            }
          } else if (mode === "sessions" && tfSec <= 4 * 3600) {
            const curDate = new Date(cur * 1000);
            const prevDate = new Date(prev * 1000);
            const curMin = curDate.getUTCHours() * 60 + curDate.getUTCMinutes();
            const prevMin = prevDate.getUTCHours() * 60 + prevDate.getUTCMinutes();
            const dayChanged = Math.floor(cur / 86400) !== Math.floor(prev / 86400);
            for (const sess of SESSION_OPENS) {
              const target = sess.hourUtc * 60;
              const crossed =
                target === 0
                  ? dayChanged
                  : (!dayChanged && prevMin < target && curMin >= target) ||
                    (dayChanged && curMin >= target && curMin - target < tfSec / 60);
              if (crossed) {
                ctx.strokeStyle = sess.color;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, size.height);
                ctx.stroke();
                ctx.fillStyle = sess.color.replace("0.35", "0.85");
                ctx.fillText(sess.label, x + 4, 6);
                break;
              }
            }
          }
        }
      }
    } finally {
      ctx.restore();
    }
  }
}
