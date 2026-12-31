// Fine-grained saves for user state (used by the browser app and by engine/state-db.js).
//
// Several windows can have the app open at once, each with its own copy of the state. Saving the whole
// copy would undo whatever another window saved in the meantime, so a window sends only what it changed
// since it last matched the server, as a list of small edits:
//
//   { path: ["settings", "theme"], value: "light" }
//   { path: ["drawings", "US:AAPL", { id: "d1" }], value: { ... } }   add or replace one list item
//   { path: ["drawings", "US:AAPL", { id: "d1" }], remove: true }
//   { path: ["drawings", "US:AAPL"], order: ["d2", "d1"] }
//   { path: ["watchlists"], value: { ... }, ifMissing: true }         a default, never an overwrite

const WHOLE = { kind: "whole" };
const DEEP = { kind: "deep" };
const each = (of) => ({ kind: "map", of });
const byId = (of = WHOLE) => ({ kind: "ids", of });
const fields = (of) => ({ kind: "fields", of });

// How finely each slice may be merged. Anything not listed is saved whole: mixing two versions of a
// paper account or a strategy would produce one that nobody made.
const DRAWINGS = each(byId());
const SHAPE = fields({
  settings: DEEP,
  drawings: DRAWINGS,
  watchlists: each(WHOLE),
  strategies: each(WHOLE),
  symbolScales: each(WHOLE),
  replaySessions: byId(),
  workspaces: byId(fields({ snapshot: fields({ settings: DEEP, drawings: DRAWINGS }) })),
});

// What the open workspace puts on screen. These belong together and to one workspace.
const VIEW_KEYS = ["layout", "panes", "active", "settings", "activeWorkspace"];
const WORKSPACE_KEYS = new Set([...VIEW_KEYS, "drawings"]);
// What a window takes over from other windows. Layout and settings stay as they are in each window.
const SHARED_KEYS = ["watchlists", "strategies", "paper", "replaySessions", "workspaces"];
const SHARED = new Set([...SHARED_KEYS, "drawings"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

/** The state as the server will hold it: JSON only, sharing nothing with the original. */
export const plain = (v) => JSON.parse(JSON.stringify(v));

export const workspaceOf = (state) => state?.activeWorkspace ?? null;

export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

const isIdList = (v) =>
  Array.isArray(v) &&
  v.every((x) => isObj(x) && typeof x.id === "string" && x.id) &&
  new Set(v.map((x) => x.id)).size === v.length;

function walk(from, to, shape, path, ops) {
  if (same(from, to)) return;
  if (to === undefined) return void ops.push({ path, remove: true });

  if (shape.kind === "ids" && isIdList(to) && (from === undefined || isIdList(from))) {
    if (from === undefined) ops.push({ path, value: [], ifMissing: true });
    const before = new Map((from || []).map((x) => [x.id, x]));
    const after = new Set(to.map((x) => x.id));
    for (const id of before.keys()) if (!after.has(id)) ops.push({ path: [...path, { id }], remove: true });
    for (const item of to) {
      const at = [...path, { id: item.id }];
      if (before.has(item.id)) walk(before.get(item.id), item, shape.of, at, ops);
      else ops.push({ path: at, value: item });
    }
    const order = to.map((x) => x.id);
    const appended = [...[...before.keys()].filter((id) => after.has(id)), ...order.filter((id) => !before.has(id))];
    if (!same(appended, order)) ops.push({ path, order });
    return;
  }

  if (["deep", "map", "fields"].includes(shape.kind) && isObj(to) && (from === undefined || isObj(from))) {
    if (from === undefined) ops.push({ path, value: {}, ifMissing: true });
    for (const k of new Set([...Object.keys(from || {}), ...Object.keys(to)])) {
      if (k === "__proto__") continue;
      const child = shape.kind === "deep" ? DEEP : shape.kind === "map" ? shape.of : shape.of[k] || WHOLE;
      walk(own(from || {}, k), own(to, k), child, [...path, k], ops);
    }
    return;
  }
  ops.push({ path, value: to });
}

/** The edits that turn one plain state into another. */
export function diffState(from, to) {
  const ops = [];
  walk(from || {}, to, SHAPE, [], ops);
  return ops;
}

const pick = (state, keep) => Object.fromEntries(Object.entries(state).filter(([k]) => keep(k)));

/** Edits that replace what is on screen on the server, which currently shows workspace `stored`. */
export function takeoverOps(from, to, stored) {
  const ops = VIEW_KEYS.map((k) => (to[k] === undefined ? { path: [k], remove: true } : { path: [k], value: to[k] }));
  // A saved workspace keeps its own copy of its drawings, so they can be replaced here. Drawings made
  // outside any workspace exist only here: keep them, apart from ones this window itself removed.
  if (stored !== null && to.drawings !== undefined) ops.push({ path: ["drawings"], value: to.drawings });
  else ops.push(...diffState({ drawings: stored === workspaceOf(from) ? from.drawings : undefined }, { drawings: to.drawings }));
  const rest = (k) => !WORKSPACE_KEYS.has(k);
  return [...ops, ...diffState(pick(from, rest), pick(to, rest))];
}

/** What a window has to send to save `to`, given that it last matched the server at `from`. */
export function saveOps(from, to) {
  return workspaceOf(from) === workspaceOf(to) ? diffState(from, to) : takeoverOps(from, to, workspaceOf(from));
}

/** Defaults the app filled in that the server doesn't have yet. */
export function defaultOps(stored, state) {
  const missing = (have, all, path) =>
    Object.keys(all).filter((k) => own(have, k) === undefined && all[k] !== undefined)
      .map((k) => ({ path: [...path, k], value: all[k], ifMissing: true }));
  return [
    ...missing(stored, state, []),
    ...(isObj(stored.settings) && isObj(state.settings) ? missing(stored.settings, state.settings, ["settings"]) : []),
  ];
}

/** What other windows changed on the server since `from`, limited to what windows share. */
export function incomingOps(from, remote) {
  const a = {}, b = {};
  for (const k of SHARED_KEYS) {
    if (remote[k] === undefined) continue;
    a[k] = from[k];
    b[k] = remote[k];
  }
  // Drawings belong to a workspace. Take them from this window's workspace, never from whichever
  // workspace another window happens to have open.
  const mine = workspaceOf(from);
  const drawings = mine !== null
    ? remote.workspaces?.find((w) => w.id === mine)?.snapshot?.drawings
    : workspaceOf(remote) === null ? remote.drawings : undefined;
  if (drawings !== undefined) {
    a.drawings = from.drawings;
    b.drawings = drawings;
  }
  return diffState(a, b);
}

/** Whether other windows have something to pick up. A workspace's own charts and zoom aren't shared. */
export const touchesShared = (ops) => ops.some((op) =>
  SHARED.has(op.path[0]) && !(op.path[0] === "workspaces" && op.path[2] === "snapshot" && op.path[3] !== "drawings"));
export const sharedOnly = (ops) => ops.filter((op) => SHARED.has(op.path[0]));
export const touchesWorkspace = (ops) => ops.some((op) => WORKSPACE_KEYS.has(op.path[0]) && !op.ifMissing);
/** Edits that are still right when the server has moved on to another workspace. */
export const outsideWorkspace = (ops, workspace) =>
  ops.filter((op) => !WORKSPACE_KEYS.has(op.path[0]) || (workspace === null && op.path[0] === "drawings"));

function applyOp(root, op) {
  let node = root;
  for (let i = 0; i < op.path.length - 1; i++) {
    const seg = op.path[i];
    let next;
    if (isObj(seg)) {
      next = Array.isArray(node) ? node.find((x) => x?.id === seg.id) : undefined;
      if (!next) return; // deleted elsewhere: a change inside it no longer applies
    } else {
      if (!isObj(node)) return;
      next = own(node, seg);
      if (next === undefined || next === null) {
        if (op.remove) return;
        node[seg] = next = isObj(op.path[i + 1]) ? [] : {};
      }
    }
    node = next;
  }
  const last = op.path.at(-1);
  if (isObj(last)) {
    if (!Array.isArray(node)) return;
    const at = node.findIndex((x) => x?.id === last.id);
    if (op.remove) { if (at >= 0) node.splice(at, 1); }
    else if (at < 0) node.push(clone(op.value));
    else if (!op.ifMissing) node[at] = clone(op.value);
    return;
  }
  if (!isObj(node)) return;
  if (op.remove) delete node[last];
  else if (op.order) {
    const list = own(node, last);
    if (!Array.isArray(list)) return;
    const rank = new Map(op.order.map((id, i) => [id, i]));
    const at = (x) => rank.get(x?.id) ?? Infinity;
    node[last] = list.map((x, i) => [x, i]).sort(([x, i], [y, j]) => (at(x) === at(y) ? i - j : at(x) - at(y))).map(([x]) => x);
  } else if (!op.ifMissing || own(node, last) === undefined) node[last] = clone(op.value);
}

/** Apply edits to a state object in place. */
export function applyOps(state, ops) {
  for (const op of ops) applyOp(state, op);
  return state;
}

/** Throws a 400 for anything that isn't a well-formed list of edits. */
export function validateOps(ops) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!Array.isArray(ops) || ops.length > 50_000) throw bad("Send { ops: [...] } with up to 50,000 edits.");
  const text = (s) => typeof s === "string" && s.length <= 200;
  for (const op of ops) {
    const path = op?.path;
    if (!Array.isArray(path) || !path.length || path.length > 24 || typeof path[0] !== "string" || !path[0] ||
        !path.every((s) => (isObj(s) ? text(s.id) && s.id : text(s) && s !== "__proto__")))
      throw bad("Each edit needs a path of names and { id } steps.");
    const kinds = [op.value !== undefined, op.remove === true, Array.isArray(op.order)].filter(Boolean).length;
    if (kinds !== 1 || (op.order && isObj(path.at(-1)))) throw bad("Each edit needs one of value, remove or order.");
  }
  return ops;
}
