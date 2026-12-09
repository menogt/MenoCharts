import { esc } from "./api.js";
import { newUid } from "./chart.js";
import { TOOL_BY_ID } from "./drawing-tools.js";

function askName(app, title, name, apply, { optional = false, existing = [] } = {}) {
  const card = app.modal(title, `<form id="workspace-name-form"><label class="field">Name
    <input name="name" type="text" maxlength="80" value="${esc(name)}" ${optional ? "" : "required"}
      ${existing.length ? 'list="existing-object-groups"' : ""}></label>
    ${existing.length ? `<datalist id="existing-object-groups">${existing.map((group) => `<option value="${esc(group)}"></option>`).join("")}</datalist>` : ""}
    ${optional ? '<p class="hint-text">Leave blank to remove the drawing from its group.</p>' : ""}
  </form>`, { foot: '<button class="btn primary" type="submit" form="workspace-name-form">Save</button>' });
  const form = card.querySelector("form"), input = form.elements.name;
  input.focus();
  input.select();
  form.onsubmit = (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!optional && !value) return;
    app.closeModal();
    apply(value);
  };
}

export function openWorkspaces(app) {
  const book = app.workspaces;
  const card = app.modal("Workspaces", `
    <p class="hint-text">The open workspace saves chart changes as you work.</p>
    <div class="workspace-list">${book.state.workspaces.map((w, i) => `<div class="workspace-row">
      <strong>${esc(w.name)}</strong><div class="workspace-actions">
        <button class="btn" type="button" data-w="open" data-i="${i}" ${w.id === book.current?.id ? "disabled" : ""}>${w.id === book.current?.id ? "Open now" : "Open"}</button>
        <button class="btn" type="button" data-w="rename" data-i="${i}">Rename</button>
        <button class="btn" type="button" data-w="duplicate" data-i="${i}">Duplicate</button>
      </div></div>`).join("") || "<p>No saved workspaces.</p>"}</div>`,
    { wide: true, foot: '<button class="btn primary" type="button" data-w="save">Save as workspace</button>' });
  for (const button of card.querySelectorAll("[data-w]")) button.onclick = () => {
    const entry = book.state.workspaces[Number(button.dataset.i)];
    const action = button.dataset.w;
    if (action === "open") {
      app.closeModal();
      app.finishDrawingEdits();
      if (book.reopen(entry.id)) {
        app.persist();
        app.flushState();
      }
      return;
    }
    const initial = action === "rename" ? entry.name : action === "duplicate" ? `${entry.name} copy` : "";
    askName(app, action === "rename" ? "Rename workspace" : action === "duplicate" ? "Duplicate workspace" : "Save workspace", initial, (name) => {
      app.finishDrawingEdits();
      if (action === "rename") book.rename(entry.id, name);
      else if (action === "duplicate") book.duplicate(entry.id, newUid(), name);
      else book.create(newUid(), name);
      app.syncToolbar();
      app.persist();
      app.flushState();
      openWorkspaces(app);
    });
  };
}

export class ObjectTree {
  constructor(app, element) {
    this.app = app;
    this.element = element;
    element.onclick = (e) => this.onClick(e.target.closest("[data-object]"));
  }

  toggle() {
    this.element.hidden = !this.element.hidden;
    this.app.drawbar?.sync();
    this.render();
  }

  render({ selectionOnly = false } = {}) {
    if (this.element.hidden) return;
    const pane = this.app.active;
    const items = pane?.drawings.items || [];
    const selected = pane?.drawings.selected;
    if (selectionOnly) {
      this.element.querySelectorAll("[data-row]").forEach((el) =>
        el.classList.toggle("selected", items[Number(el.dataset.row)] === selected));
      return;
    }
    const groups = new Map();
    for (const [i, drawing] of items.entries()) {
      const group = drawing.group || "";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push([i, drawing]);
    }
    const row = (i, d) => {
      const title = d.name || TOOL_BY_ID[d.type]?.label || d.type;
      return `<div class="object-row ${d === selected ? "selected" : ""}" data-row="${i}">
        <button type="button" class="object-name" data-object="select" data-i="${i}" title="${esc(title)}">${esc(title)}</button>
        <div class="object-actions">
          <button type="button" class="btn" data-object="visibility" data-i="${i}">${d.hidden ? "Show" : "Hide"}</button>
          <button type="button" class="btn" data-object="lock" data-i="${i}">${d.locked ? "Unlock" : "Lock"}</button>
          <button type="button" class="btn" data-object="rename" data-i="${i}" ${d.locked ? "disabled" : ""}>Rename</button>
          <button type="button" class="btn" data-object="group" data-i="${i}" ${d.locked ? "disabled" : ""}>Group</button>
          <button type="button" class="btn" data-object="delete" data-i="${i}" ${d.locked ? "disabled" : ""}>Delete</button>
        </div></div>`;
    };
    const list = [...groups].map(([group, children]) =>
      `<section class="object-group">${group ? `<h4>${esc(group)}</h4>` : ""}${children.map(([i, d]) => row(i, d)).join("")}</section>`).join("");
    const symbol = pane?.cfg.symbol;
    this.element.innerHTML = `<header><div><strong>Object Tree</strong><small>${esc(symbol || "")}</small></div>
      <button class="btn" type="button" data-object="close" aria-label="Close Object Tree">×</button></header>
      <div class="object-history">
        <button type="button" class="btn" data-object="undo" ${this.app.drawingHistory.available(symbol, "undo") ? "" : "disabled"}>Undo</button>
        <button type="button" class="btn" data-object="redo" ${this.app.drawingHistory.available(symbol, "redo") ? "" : "disabled"}>Redo</button>
      </div><div class="object-list">${list || '<p class="hint-text">No drawings on this symbol.</p>'}</div>`;
  }

  onClick(button) {
    if (!button) return;
    const app = this.app, pane = app.active;
    const action = button.dataset.object;
    if (action === "close") return this.toggle();
    if (action === "undo" || action === "redo") return app.undoDrawings(action);
    const layer = pane?.drawings;
    const d = layer?.items[Number(button.dataset.i)];
    if (!d) return;
    pane.selectDrawing(d);
    if (action === "select") return;
    const symbol = pane.cfg.symbol;
    const update = (key, value) => {
      if (app.active !== pane || pane.cfg.symbol !== symbol || !layer.items.includes(d)) return;
      d[key] = value;
      layer.update();
      app.saveDrawings(symbol, layer.items);
    };
    if (action === "visibility") return update("hidden", !d.hidden);
    if (action === "lock") return update("locked", !d.locked);
    if (d.locked) return;
    if (action === "delete") return pane.deleteSelectedDrawing();
    if (action === "rename") return askName(app, "Rename drawing", d.name || TOOL_BY_ID[d.type]?.label || d.type, (name) => update("name", name));
    if (action === "group") return askName(app, "Group drawing", d.group || "", (name) => update("group", name), {
      optional: true, existing: [...new Set(layer.items.map((item) => item.group).filter(Boolean))],
    });
  }
}
