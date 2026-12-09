// Shared multiplexed WebSocket client for Meno Engine (/api/v1/ws).
// One socket serves up to 16 chart panes without hitting HTTP/1.1 connection limits.

class MenoStreamClient {
  constructor() {
    this.ws = null;
    this.subs = new Map(); // paneKey -> { spec, onEvent }
    this.reconnectAttempts = 0;
    this._reconnectTimer = null;
  }

  _supported() {
    return typeof window !== "undefined" && Boolean(window.location?.host) && typeof WebSocket !== "undefined";
  }

  _url() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/api/v1/ws`;
  }

  _ensureSocket() {
    if (!this._supported() || !this.subs.size) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;

    let ws;
    try {
      ws = new WebSocket(this._url());
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempts = 0;
      for (const [key, { spec }] of this.subs) {
        this._send({ type: "subscribe", key, ...spec });
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg?.key) return;
      const entry = this.subs.get(msg.key);
      entry?.onEvent(msg);
    };

    ws.onerror = () => {
      /* handled in onclose */
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const { onEvent } of this.subs.values()) {
        onEvent({ type: "status", state: "reconnecting" });
      }
      if (this.subs.size) this._scheduleReconnect();
    };
  }

  _scheduleReconnect() {
    if (!this.subs.size || this._reconnectTimer) return;
    this.reconnectAttempts++;
    const delay = Math.min(15000, 1000 * 2 ** Math.min(this.reconnectAttempts - 1, 4));
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._ensureSocket();
    }, delay);
  }

  _send(payload) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  subscribe(key, spec, onEvent) {
    if (!this._supported()) return () => {};
    this.subs.set(key, { spec, onEvent });
    this._ensureSocket();
    this._send({ type: "subscribe", key, ...spec });
    return () => this.unsubscribe(key);
  }

  unsubscribe(key) {
    if (!this.subs.has(key)) return;
    this.subs.delete(key);
    this._send({ type: "unsubscribe", key });
    if (!this.subs.size) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
      if (this.ws) {
        try { this.ws.close(); } catch { /* ignore */ }
        this.ws = null;
      }
    }
  }
}

export const stream = new MenoStreamClient();
