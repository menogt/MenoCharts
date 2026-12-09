import { api, esc } from "./api.js";
import { ROUTES } from "../lib/feed-identity.js";

const markets = {
  forex: "Forex",
  spotMetals: "Spot metals",
  usStocks: "US stocks",
  crypto: "Crypto spot",
  perpetual: "Perpetual futures",
};

export async function openDataSources(app) {
  const card = app.modal("Data Sources", '<div data-source-body role="status">Loading providers…</div>', {
    wide: true, foot: '<button type="button" class="btn" data-source-back>Back to Settings</button>',
  });
  const body = card.querySelector("[data-source-body]");
  card.querySelector("[data-source-back]").onclick = () => app.openSettings();
  let state;
  try { state = await api.get("/api/v1/providers"); }
  catch { body.textContent = "Could not load data providers. Check that Meno Charts is running."; return; }
  if (!body.isConnected) return;
  const names = Object.fromEntries(state.providers.map((p) => [p.id, p.name]));
  const routing = Object.entries(ROUTES).map(([market, ids]) =>
    `<label class="field">${markets[market]}<select name="${market}">${ids.map((id) =>
      `<option value="${id}" ${state.routing[market] === id ? "selected" : ""}>${esc(names[id] || "Automatic")}</option>`).join("")}</select></label>`).join("");
  const capSummary = (p) => {
    const c = p.capabilities;
    if (!c) return "";
    const parts = [c.stream ? "Live stream" : "Polling"];
    if (c.historyWindow) parts.push(c.historyWindow);
    return parts.join(" · ");
  };
  body.innerHTML = `<form data-source-routing><div class="form-grid">${routing}</div>
    <p class="hint-text">Automatic can switch providers. A pin keeps the selected feed for that market. Gold and silver charts can override their default from the chart badge. Explicit exchange symbols keep their own route.</p>
    <button type="submit" class="btn primary">Save routing</button></form>
    <p data-source-status role="status"></p>
    <div class="data-source-grid">${state.providers.map((p) => `<section class="data-source-card" data-provider="${p.id}">
      <strong>${esc(p.name)}</strong><span>${esc(p.markets.join(" · "))}</span>
      <span data-config>${esc(p.configuration)}</span>
      ${capSummary(p) ? `<span class="hint-text" data-limits>${esc(capSummary(p))}</span>` : ""}
      <div data-health></div>
      ${p.id === "oanda" ? `<form data-source-oanda>
        <label class="field">Account<select name="account">
          <option value="practice">Practice</option><option value="live" ${state.oandaAccount === "live" ? "selected" : ""}>Live</option>
        </select></label>
        <label class="field">Token<input name="token" type="password" autocomplete="new-password" placeholder="Leave blank to keep saved token"></label>
        <button type="submit" class="btn">Save account</button>
      </form>` : ""}
      <button type="button" class="btn" data-source-test>Test Connection</button>
    </section>`).join("")}</div>`;

  const feedback = body.querySelector("[data-source-status]");
  function renderHealth(el, health) {
    el.replaceChildren();
    const status = health?.results?.map((r) => r.ok ? `${r.market}: usable candles` : `${r.market}: ${r.message}`) ||
      [health?.message || "Connection not tested"];
    if (health?.verifiedAt) status.push(`Last verified: ${new Date(health.verifiedAt).toLocaleString()}`);
    for (const text of status) {
      const line = document.createElement("div");
      line.textContent = text;
      el.appendChild(line);
    }
  }
  for (const p of state.providers) {
    const el = body.querySelector(`[data-provider="${p.id}"]`), health = el.querySelector("[data-health]");
    renderHealth(health, p.health);
    el.querySelector("[data-source-test]").onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      health.textContent = "Testing market data…";
      try { renderHealth(health, await api.post(`/api/v1/providers/${encodeURIComponent(p.id)}/test`, {})); }
      catch { health.textContent = "The local test request failed. Retry in a moment."; }
      finally { b.disabled = false; }
    };
  }
  const save = async (event, changes) => {
    event.preventDefault();
    const b = event.submitter;
    if (b) b.disabled = true;
    feedback.textContent = "";
    try {
      const saved = await api.put("/api/v1/providers/routing", changes);
      feedback.textContent = "Saved. Open charts are refreshing.";
      for (const pane of app.panes)
        if (!pane.replay && (!changes.routing || !pane.sourceProvider())) pane.load({ keepView: true, retry: true, discard: true });
      if (changes.oanda) {
        body.querySelector("[data-source-oanda] [name=token]").value = "";
        body.querySelector('[data-provider="oanda"] [data-config]').textContent =
          saved.providers.find((p) => p.id === "oanda").configuration;
        renderHealth(body.querySelector('[data-provider="oanda"] [data-health]'), null);
      }
    } catch (error) { feedback.textContent = error.message; }
    finally { if (b) b.disabled = false; }
  };
  body.querySelector("[data-source-routing]").onsubmit = (e) => save(e, { routing: Object.fromEntries(new FormData(e.currentTarget)) });
  body.querySelector("[data-source-oanda]").onsubmit = (e) => {
    const oanda = Object.fromEntries(new FormData(e.currentTarget));
    if (!oanda.token) delete oanda.token;
    return save(e, { oanda });
  };
}
