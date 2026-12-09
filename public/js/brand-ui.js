// Meno Charts brand watermark, creator CTAs (GitHub Star, YouTube Subscribe, menopixels.studio),
// and Apache 2.0 / MIT Open-Source Licenses modal.
import { esc } from "./api.js";
import { EDITION_LABEL } from "./edition.js";

export const MENO_SITE_URL = "https://menopixels.studio";
export const MENO_GITHUB_URL = "https://github.com/menogt/MenoCharts";
export const MENO_YOUTUBE_URL = "https://www.youtube.com/@meno6767";
export const MENO_YOUTUBE_SUB_URL = "https://www.youtube.com/@meno6767?sub_confirmation=1";

const ICON_STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.3l-5.8 3.1 1.1-6.5-4.7-4.6 6.5-.9z"/></svg>';
const ICON_YT = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="3.5"/><polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none"/></svg>';
const ICON_GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
const ICON_INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10v6M12 7.2h.01"/></svg>';

function creatorLinksHtml({ includeAbout = true } = {}) {
  return `
    <div class="meno-cta-list">
      <a class="meno-cta meno-cta-gh" href="${MENO_GITHUB_URL}" target="_blank" rel="noopener noreferrer">
        ${ICON_STAR}
        <span><b>Star on GitHub</b><small>menogt/MenoCharts · MIT Open Source</small></span>
      </a>
      <a class="meno-cta meno-cta-yt" href="${MENO_YOUTUBE_SUB_URL}" target="_blank" rel="noopener noreferrer">
        ${ICON_YT}
        <span><b>Subscribe on YouTube</b><small>@meno6767 · Tutorials &amp; setups</small></span>
      </a>
      <a class="meno-cta meno-cta-site" href="${MENO_SITE_URL}" target="_blank" rel="noopener noreferrer">
        ${ICON_GLOBE}
        <span><b>Visit menopixels.studio</b><small>Tools, releases &amp; studio updates</small></span>
      </a>
      ${includeAbout ? `
        <button type="button" class="meno-cta meno-cta-about" data-meno-about>
          ${ICON_INFO}
          <span><b>About &amp; Open Source Licenses</b><small>MIT, Apache 2.0 &amp; disclaimers</small></span>
        </button>` : ""}
    </div>
  `;
}

export function mountChartWatermark(paneEl, app) {
  const wrap = document.createElement("div");
  wrap.className = "meno-wm-wrap";
  wrap.innerHTML = `
    <button type="button" class="meno-watermark" aria-haspopup="true" aria-expanded="false" title="Meno Charts by Menaka / Meno Pixels — GitHub, YouTube &amp; menopixels.studio">
      <img src="/brand/meno-mark.png?v=1.5.0" alt="Meno Charts" width="16" height="16">
      <span>Meno</span>
    </button>
    <div class="meno-brand-pop" hidden role="dialog" aria-label="Meno Charts creator links">
      <div class="meno-brand-head">
        <img src="/brand/meno-mark.png?v=1.5.0" alt="" width="28" height="28">
        <div>
          <strong>Meno Charts</strong>
          <span>by Menaka · Meno Pixels</span>
        </div>
        <button type="button" class="meno-wm-close" aria-label="Close">×</button>
      </div>
      ${creatorLinksHtml({ includeAbout: true })}
    </div>
  `;
  paneEl.appendChild(wrap);

  const btn = wrap.querySelector(".meno-watermark");
  const pop = wrap.querySelector(".meno-brand-pop");
  const closeBtn = wrap.querySelector(".meno-wm-close");
  const aboutBtn = wrap.querySelector("[data-meno-about]");

  const close = () => {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };

  const toggle = (e) => {
    e.stopPropagation();
    const opening = pop.hidden;
    document.querySelectorAll(".meno-brand-pop").forEach((el) => {
      if (el !== pop) {
        el.hidden = true;
        el.parentElement?.querySelector(".meno-watermark")?.setAttribute("aria-expanded", "false");
      }
    });
    pop.hidden = !opening;
    btn.setAttribute("aria-expanded", String(opening));
  };

  btn.addEventListener("pointerdown", (e) => e.stopPropagation());
  btn.addEventListener("click", toggle);
  pop.addEventListener("pointerdown", (e) => e.stopPropagation());
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); close(); });
  aboutBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
    openAboutModal(app);
  });

  const onDocDown = (e) => {
    if (!wrap.contains(e.target)) close();
  };
  const onDocKey = (e) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("pointerdown", onDocDown);
  document.addEventListener("keydown", onDocKey);

  return () => {
    document.removeEventListener("pointerdown", onDocDown);
    document.removeEventListener("keydown", onDocKey);
    wrap.remove();
  };
}

export function openAboutModal(app) {
  const ed = EDITION_LABEL || "Standard Edition";
  const body = `
    <div class="meno-about">
      <div class="meno-about-hero">
        <img src="/brand/meno-mark.png?v=1.5.0" alt="Meno Charts" width="44" height="44">
        <div>
          <h3>Meno Charts · ${esc(ed)}</h3>
          <p>Open-source multi-pane financial charting &amp; local MetaTrader 5 terminal crafted by <b>Menaka / Meno Pixels</b>.</p>
        </div>
      </div>

      ${creatorLinksHtml({ includeAbout: false })}

      <div class="meno-license-box">
        <h4>MIT License (Meno Charts)</h4>
        <p>Copyright &copy; 2026 <b>Menaka / Meno Pixels</b> (<a href="${MENO_SITE_URL}" target="_blank" rel="noopener noreferrer">menopixels.studio</a>) and upstream foundation Copyright &copy; 2026 Lewis Jackson.</p>
        <h4>Third-Party Chart Engine Attribution (Apache License 2.0)</h4>
        <p>Meno Charts includes <b>TradingView Lightweight Charts&trade;</b>, Copyright &copy; 2026 TradingView, Inc., licensed under the <a href="/vendor/lightweight-charts.LICENSE" target="_blank" rel="noopener noreferrer">Apache License 2.0</a>. Official project site: <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">https://www.tradingview.com/</a>.</p>
        <h4>Independence &amp; Market Data Notice</h4>
        <p>Meno Charts is an independent open-source project by Meno Pixels and is not affiliated with, endorsed by, or connected to TradingView, Inc. Public market feeds and local MetaTrader 5 terminal data remain subject to each provider&apos;s terms and broker agreements. Nothing in this software is financial advice.</p>
      </div>
    </div>
  `;
  app.modal("About Meno Charts & Open Source Licenses", body, {
    foot: `<button type="button" class="btn primary" data-close-about>Done</button>`,
  });
  document.querySelector("[data-close-about]")?.addEventListener("click", () => app.closeModal());
}
