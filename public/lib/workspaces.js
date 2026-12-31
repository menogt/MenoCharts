const copy = (value) => structuredClone(value);

export function workspaceSnapshot(state, panes, active) {
  return copy({ layout: state.layout, panes, active, drawings: state.drawings, settings: state.settings });
}

export class Workspaces {
  constructor(state, capture, restore) {
    this.state = state;
    this.capture = capture;
    this.restore = restore;
    state.workspaces ||= [];
  }

  get current() {
    return this.state.workspaces.find((entry) => entry.id === this.state.activeWorkspace);
  }

  checkpoint() {
    if (this.current) this.current.snapshot = this.capture();
  }

  create(id, name) {
    this.checkpoint();
    const entry = { id, name, snapshot: this.capture() };
    this.state.workspaces.push(entry);
    this.state.activeWorkspace = id;
    return entry;
  }

  reopen(id) {
    const entry = this.state.workspaces.find((w) => w.id === id);
    if (!entry || this.current?.id === id) return false;
    this.checkpoint();
    this.state.activeWorkspace = id;
    this.restore(copy(entry.snapshot));
    return true;
  }

  rename(id, name) {
    const entry = this.state.workspaces.find((w) => w.id === id);
    if (entry) entry.name = name;
  }

  duplicate(id, newId, name) {
    this.checkpoint();
    const entry = this.state.workspaces.find((w) => w.id === id);
    if (entry) this.state.workspaces.push({ id: newId, name, snapshot: copy(entry.snapshot) });
  }
}

export class DrawingHistory {
  constructor() { this.bySymbol = new Map(); }

  record(symbol, before, after) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (!this.bySymbol.has(symbol)) this.bySymbol.set(symbol, { undo: [], redo: [] });
    const stack = this.bySymbol.get(symbol);
    stack.undo.push({ before: copy(before), after: copy(after) });
    if (stack.undo.length > 50) stack.undo.shift();
    stack.redo.length = 0;
  }

  // Undo restores a whole list, which would take back what another window has drawn since.
  forget(symbol) { this.bySymbol.delete(symbol); }

  available(symbol, direction) { return !!this.bySymbol.get(symbol)?.[direction]?.length; }

  step(symbol, direction) {
    const stack = this.bySymbol.get(symbol);
    const action = stack?.[direction]?.pop();
    if (!action) return null;
    stack[direction === "undo" ? "redo" : "undo"].push(action);
    return copy(direction === "undo" ? action.before : action.after);
  }
}

export function paneShortcut(event, count) {
  if (!event.altKey || event.ctrlKey || event.metaKey) return -1;
  const digit = /^Digit([1-8])$/.exec(event.code)?.[1] || (/^[1-8]$/.test(event.key) ? event.key : null);
  if (!digit) return -1;
  const index = Number(digit) - 1 + (event.shiftKey ? 8 : 0);
  return index < count ? index : -1;
}
