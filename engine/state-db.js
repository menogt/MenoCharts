// Meno Engine SQLite user-state and indicator-templates store (`meno-state.db`).
// Kept separate from `meno-market.db` so clearing cached market candles never touches
// user watchlists, drawings, workspaces, or templates. Migrates legacy `state.json` once.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "../lib/store.js";
import { applyOps, touchesWorkspace, validateOps } from "../public/lib/state-sync.js";

const HEX = /^#[a-f0-9]{6}$/i;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class StateDb {
  constructor({ dataDir = DATA_DIR, dbPath = null } = {}) {
    this.dataDir = dataDir;
    if (dbPath === ":memory:") {
      this.dbPath = ":memory:";
    } else {
      fs.mkdirSync(dataDir, { recursive: true });
      this.dbPath = dbPath || path.join(dataDir, "meno-state.db");
    }
    this.db = new DatabaseSync(this.dbPath);
    this.closed = false;
    this._init();
  }

  _init() {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS state_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS state_kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indicator_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        indicators_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_log (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        fired_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS drawing_presets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        style_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this._stmts = {
      getMeta: this.db.prepare("SELECT value FROM state_meta WHERE key = ?"),
      setMeta: this.db.prepare("INSERT OR REPLACE INTO state_meta (key, value) VALUES (?, ?)"),
      allState: this.db.prepare("SELECT key, value_json FROM state_kv"),
      getStateKey: this.db.prepare("SELECT value_json FROM state_kv WHERE key = ?"),
      upsertState: this.db.prepare(`
        INSERT INTO state_kv (key, value_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `),
      deleteState: this.db.prepare("DELETE FROM state_kv WHERE key = ?"),
      listTemplates: this.db.prepare(
        "SELECT id, name, indicators_json, created_at, updated_at FROM indicator_templates ORDER BY updated_at DESC, name ASC",
      ),
      upsertTemplate: this.db.prepare(`
        INSERT INTO indicator_templates (id, name, indicators_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          indicators_json = excluded.indicators_json,
          updated_at = excluded.updated_at
      `),
      deleteTemplate: this.db.prepare("DELETE FROM indicator_templates WHERE id = ?"),
      countTemplates: this.db.prepare("SELECT COUNT(*) AS n FROM indicator_templates"),
      countStateKeys: this.db.prepare("SELECT COUNT(*) AS n FROM state_kv"),
      allAlerts: this.db.prepare("SELECT data_json FROM alerts ORDER BY updated_at ASC"),
      clearAlerts: this.db.prepare("DELETE FROM alerts"),
      upsertAlert: this.db.prepare("INSERT OR REPLACE INTO alerts (id, data_json, updated_at) VALUES (?, ?, ?)"),
      allAlertLog: this.db.prepare("SELECT data_json FROM alert_log ORDER BY fired_at DESC LIMIT 500"),
      clearAlertLog: this.db.prepare("DELETE FROM alert_log"),
      upsertAlertLog: this.db.prepare("INSERT OR REPLACE INTO alert_log (id, data_json, fired_at) VALUES (?, ?, ?)"),
      countAlerts: this.db.prepare("SELECT COUNT(*) AS n FROM alerts"),
      listPresets: this.db.prepare("SELECT id, name, style_json, updated_at FROM drawing_presets ORDER BY updated_at DESC, name ASC"),
      upsertPreset: this.db.prepare(`
        INSERT INTO drawing_presets (id, name, style_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          style_json = excluded.style_json,
          updated_at = excluded.updated_at
      `),
      deletePreset: this.db.prepare("DELETE FROM drawing_presets WHERE id = ?"),
    };

    if (this.dbPath !== ":memory:") {
      this.migrateLegacyStateJson();
      this.migrateLegacyAlertsJson();
    }
  }

  _inTransaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
  }

  getState() {
    const out = {};
    for (const row of this._stmts.allState.all()) {
      try {
        out[row.key] = JSON.parse(row.value_json);
      } catch { /* skip corrupt row */ }
    }
    return out;
  }

  patchState(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw Object.assign(new Error("State patch must be a JSON object."), { status: 400 });
    }
    const now = Date.now();
    this._inTransaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        this._stmts.upsertState.run(key, JSON.stringify(value), now);
      }
    });
    return { ok: true };
  }

  /**
   * Apply small edits (public/lib/state-sync.js) so windows only save what they changed.
   * `workspace` is the workspace the window was in when it last matched this state. If another window has
   * since switched workspaces, edits to what's on screen would land in the wrong one: refuse with a 409.
   */
  applyStateOps(ops, { workspace, sanitize = (s) => s } = {}) {
    validateOps(ops);
    const read = (key) => {
      try { return JSON.parse(this._stmts.getStateKey.get(key)?.value_json ?? "null") ?? undefined; } catch { return undefined; }
    };
    const now = Date.now();
    this._inTransaction(() => {
      const stored = read("activeWorkspace") ?? null;
      if (workspace !== undefined && (workspace ?? null) !== stored && touchesWorkspace(ops)) {
        throw Object.assign(new Error("Another window opened a different workspace."), { status: 409, workspace: stored });
      }
      const slice = {};
      const keys = new Set(ops.map((op) => op.path[0]));
      for (const key of keys) {
        const value = read(key);
        if (value !== undefined) slice[key] = value;
      }
      applyOps(slice, ops);
      const clean = sanitize(slice);
      for (const key of keys) {
        if (clean[key] === undefined) this._stmts.deleteState.run(key);
        else this._stmts.upsertState.run(key, JSON.stringify(clean[key]), now);
      }
    });
    return { ok: true };
  }

  /** The broker clock that one MT5 symbol's saved times are for: { venue, base, dst }, or null. */
  drawingClock(symbol) {
    try { return JSON.parse(this._stmts.getMeta.get(`mt5_drawings_clock:${symbol}`)?.value ?? "null"); } catch { return null; }
  }

  /**
   * Run `convert` (null for no change) over one symbol's drawings, in the open workspace and the saved ones,
   * and note the clock they are for now. Returns whether there were any to move.
   */
  moveDrawings(symbol, convert, note) {
    const read = (name) => {
      try { return JSON.parse(this._stmts.getStateKey.get(name)?.value_json ?? "null"); } catch { return null; }
    };
    let moved = false;
    this._inTransaction(() => {
      if (convert) {
        const now = Date.now(), drawings = read("drawings"), workspaces = read("workspaces");
        if (drawings?.[symbol]?.length) {
          drawings[symbol] = convert(drawings[symbol]);
          this._stmts.upsertState.run("drawings", JSON.stringify(drawings), now);
          moved = true;
        }
        const saved = Array.isArray(workspaces) ? workspaces.filter((w) => w?.snapshot?.drawings?.[symbol]?.length) : [];
        for (const w of saved) w.snapshot.drawings[symbol] = convert(w.snapshot.drawings[symbol]);
        if (saved.length) {
          this._stmts.upsertState.run("workspaces", JSON.stringify(workspaces), now);
          moved = true;
        }
      }
      this._stmts.setMeta.run(`mt5_drawings_clock:${symbol}`, note);
    });
    return moved;
  }

  listTemplates() {
    return this._stmts.listTemplates.all().map((row) => ({
      id: row.id,
      name: row.name,
      indicators: JSON.parse(row.indicators_json || "[]"),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  saveTemplate({ id = null, name, indicators }) {
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) {
      throw Object.assign(new Error("Enter a template name."), { status: 400 });
    }
    if (!Array.isArray(indicators) || !indicators.length) {
      throw Object.assign(new Error("Add at least one indicator to save a template."), { status: 400 });
    }
    const sanitized = indicators.slice(0, 30).map((ind) => ({
      id: String(ind.id || ""),
      ...(ind.params && typeof ind.params === "object" ? { params: ind.params } : {}),
      ...(ind.colors && typeof ind.colors === "object" ? { colors: ind.colors } : {}),
      ...(ind.tf ? { tf: String(ind.tf) } : {}),
    })).filter((ind) => ind.id);
    if (!sanitized.length) {
      throw Object.assign(new Error("Template must contain valid indicators."), { status: 400 });
    }
    const now = Date.now();
    const tplId = id && /^[a-z0-9_-]{4,40}$/i.test(String(id)) ? String(id) : `tpl_${randomBytes(6).toString("hex")}`;
    this._stmts.upsertTemplate.run(tplId, cleanName, JSON.stringify(sanitized), now, now);
    return { id: tplId, name: cleanName, indicators: sanitized, createdAt: now, updatedAt: now };
  }

  deleteTemplate(id) {
    const clean = String(id || "");
    if (!clean) throw Object.assign(new Error("Template ID is required."), { status: 400 });
    this._stmts.deleteTemplate.run(clean);
    return { ok: true };
  }

  listDrawingPresets() {
    return this._stmts.listPresets.all().map((row) => ({
      id: row.id,
      name: row.name,
      style: JSON.parse(row.style_json || "{}"),
      updatedAt: row.updated_at,
    }));
  }

  saveDrawingPreset({ id = null, name, style }) {
    const cleanName = String(name || "").trim().slice(0, 60);
    if (!cleanName) throw Object.assign(new Error("Enter a preset name."), { status: 400 });
    if (!style || typeof style !== "object" || Array.isArray(style)) {
      throw Object.assign(new Error("Style must be an object."), { status: 400 });
    }
    const clean = {
      ...Object.fromEntries(["color", "fillColor", "textColor"].filter((k) => HEX.test(style[k])).map((k) => [k, style[k]])),
      ...(Number.isFinite(style.opacity) ? { opacity: clamp(style.opacity, 0.1, 1) } : {}),
      ...(Number.isFinite(style.fillOpacity) ? { fillOpacity: clamp(style.fillOpacity, 0, 0.85) } : {}),
      ...(Number.isFinite(style.fontSize) ? { fontSize: clamp(style.fontSize, 9, 28) } : {}),
      ...(typeof style.bold === "boolean" ? { bold: style.bold } : {}),
      ...(Number.isFinite(Number(style.width)) ? { width: Math.max(1, Math.min(12, Number(style.width))) } : {}),
      ...(["solid", "dashed", "dotted"].includes(style.lineStyle) ? { lineStyle: style.lineStyle } : {}),
      ...(typeof style.extendLeft === "boolean" ? { extendLeft: style.extendLeft } : {}),
      ...(typeof style.extendRight === "boolean" ? { extendRight: style.extendRight } : {}),
      ...(Array.isArray(style.levels) && style.levels.length ? { levels: style.levels.filter(Number.isFinite).slice(0, 24) } : {}),
      ...(["multi", "single"].includes(style.fibColorMode) ? { fibColorMode: style.fibColorMode } : {}),
      ...(typeof style.fibBackground === "boolean" ? { fibBackground: style.fibBackground } : {}),
    };
    const levelColors = Object.entries(style.levelColors && typeof style.levelColors === "object" ? style.levelColors : {})
      .filter(([level, color]) => level.trim() && Number.isFinite(Number(level)) && HEX.test(color)).slice(0, 24);
    if (levelColors.length) clean.levelColors = Object.fromEntries(levelColors);
    const now = Date.now();
    const presetId = id && /^[a-z0-9_-]{4,40}$/i.test(String(id)) ? String(id) : `dpr_${randomBytes(6).toString("hex")}`;
    this._stmts.upsertPreset.run(presetId, cleanName, JSON.stringify(clean), now);
    return { id: presetId, name: cleanName, style: clean, updatedAt: now };
  }

  deleteDrawingPreset(id) {
    const clean = String(id || "");
    if (!clean) throw Object.assign(new Error("Preset ID is required."), { status: 400 });
    this._stmts.deletePreset.run(clean);
    return { ok: true };
  }

  migrateLegacyStateJson() {
    if (this._stmts.getMeta.get("legacy_state_migrated")?.value === "1") return false;
    const legacyPath = path.join(this.dataDir, "state.json");
    let migrated = false;
    if (fs.existsSync(legacyPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(legacyPath, "utf8"));
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          this.patchState(raw);
          migrated = true;
        }
      } catch { /* ignore unreadable legacy state */ }
    }
    this._stmts.setMeta.run("legacy_state_migrated", "1");
    return migrated;
  }

  getAlerts() {
    return this._stmts.allAlerts.all().map((r) => JSON.parse(r.data_json));
  }

  saveAlerts(list) {
    const arr = Array.isArray(list) ? list : [];
    const now = Date.now();
    this._inTransaction(() => {
      this._stmts.clearAlerts.run();
      arr.forEach((a, i) => {
        if (!a?.id) return;
        this._stmts.upsertAlert.run(String(a.id), JSON.stringify(a), now + i);
      });
    });
  }

  getAlertLog() {
    return this._stmts.allAlertLog.all().map((r) => JSON.parse(r.data_json));
  }

  saveAlertLog(entries) {
    const arr = Array.isArray(entries) ? entries.slice(0, 500) : [];
    const now = Date.now();
    this._inTransaction(() => {
      this._stmts.clearAlertLog.run();
      arr.forEach((e, i) => {
        if (!e?.id) return;
        const ts = Date.parse(e.at) || (now - i);
        this._stmts.upsertAlertLog.run(String(e.id), JSON.stringify(e), ts);
      });
    });
  }

  migrateLegacyAlertsJson() {
    if (this._stmts.getMeta.get("legacy_alerts_migrated")?.value === "1") return false;
    let migrated = false;
    const alertsPath = path.join(this.dataDir, "alerts.json");
    if (fs.existsSync(alertsPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(alertsPath, "utf8"));
        if (Array.isArray(raw) && raw.length) {
          this.saveAlerts(raw);
          migrated = true;
        }
      } catch { /* ignore corrupt file */ }
    }
    const logPath = path.join(this.dataDir, "alert-log.json");
    if (fs.existsSync(logPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(logPath, "utf8"));
        if (Array.isArray(raw) && raw.length) {
          this.saveAlertLog(raw);
          migrated = true;
        }
      } catch { /* ignore corrupt file */ }
    }
    this._stmts.setMeta.run("legacy_alerts_migrated", "1");
    return migrated;
  }

  stats() {
    let dbBytes = 0;
    if (this.dbPath !== ":memory:") {
      try { dbBytes = fs.statSync(this.dbPath).size; } catch { /* ignore */ }
    }
    return {
      path: this.dbPath,
      stateKeys: Number(this._stmts.countStateKeys.get()?.n || 0),
      templates: Number(this._stmts.countTemplates.get()?.n || 0),
      alerts: Number(this._stmts.countAlerts.get()?.n || 0),
      dbBytes,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.dbPath !== ":memory:") {
      try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
    }
    try { this.db.close(); } catch { /* ignore */ }
  }
}

const byDir = new Map();

export function getStateDb(dataDir = DATA_DIR) {
  const key = path.resolve(dataDir);
  if (!byDir.has(key) || byDir.get(key).closed) {
    byDir.set(key, new StateDb({ dataDir: key }));
  }
  return byDir.get(key);
}

export function closeAllStateDbs() {
  for (const db of byDir.values()) db.close();
  byDir.clear();
}
