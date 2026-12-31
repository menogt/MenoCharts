// Zero-dependency RFC 6455 WebSocket server for Meno Engine (/api/v1/ws).
// Supports one multiplexed connection per browser tab (up to 16 panes) with
// same-origin validation, masked client frames, ping/pong keepalive, and clean close.

import { createHash } from "node:crypto";
import { isWebMode, isLimitedTest, isTestExpired, hasValidTestCookie, isAllowedOrigin } from "./web-security.js";
import { DEMO_LIMITS } from "./build-edition.js";
import { clientIp } from "./rate-limit.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 64 * 1024;

export function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = buf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, buf]);
}

function isAllowedUpgrade(req, allowRequest) {
  if (typeof allowRequest === "function" && !allowRequest(req)) return false;
  if (isTestExpired()) return false;
  if (isLimitedTest() && process.env.MENO_TEST_PASSCODE && !hasValidTestCookie(req)) return false;
  return isAllowedOrigin(req, { requireOrigin: isWebMode() });
}

class WsClient {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.closed = false;
    this.alive = true;
    this._buf = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._fragBytes = 0;
    this._onMessage = onMessage;
    this._onClose = onClose;

    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this._cleanup());
    socket.on("end", () => this._cleanup());
  }

  sendJson(obj) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(0x1, JSON.stringify(obj)));
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  ping() {
    if (this.closed || this.socket.destroyed) return;
    if (!this.alive) return this.close(1001);
    this.alive = false;
    try {
      this.socket.write(encodeFrame(0x9));
    } catch {
      this.close();
    }
  }

  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    if (!this.socket.destroyed) {
      try {
        const b = Buffer.alloc(2);
        b.writeUInt16BE(code, 0);
        this.socket.end(encodeFrame(0x8, b));
      } catch {
        this.socket.destroy();
      }
    }
    this._cleanup();
  }

  _cleanup() {
    if (this._cleaned) return;
    this._cleaned = true;
    this.closed = true;
    this._buf = Buffer.alloc(0);
    this._fragChunks = [];
    this._fragBytes = 0;
    this._onClose?.(this);
  }

  _onData(chunk) {
    if (this.closed) return;
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    if (this._buf.length > MAX_PAYLOAD * 2) return this.close(1009);

    while (this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (this._buf.length < 4) return;
        len = this._buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this._buf.length < 10) return;
        const big = this._buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) return this.close(1009);
        len = Number(big);
        offset = 10;
      }

      if (len > MAX_PAYLOAD) return this.close(1009);
      if (!masked) return this.close(1002);
      const maskLen = 4;
      if (this._buf.length < offset + maskLen + len) return;

      const payload = Buffer.allocUnsafe(len);
      const mask = this._buf.subarray(offset, offset + 4);
      const dataStart = offset + 4;
      for (let i = 0; i < len; i++) payload[i] = this._buf[dataStart + i] ^ mask[i & 3];
      this._buf = this._buf.subarray(offset + maskLen + len);
      this.alive = true;

      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        if (!this.socket.destroyed) this.socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }
      if (opcode === 0x0) {
        if (this._fragOpcode == null) return this.close(1002);
        this._fragBytes += payload.length;
        if (this._fragBytes > MAX_PAYLOAD) return this.close(1009);
        this._fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const op = this._fragOpcode;
          this._fragOpcode = null;
          this._fragChunks = [];
          this._fragBytes = 0;
          if (op === 0x1) this._dispatchText(full.toString("utf8"));
        }
        continue;
      }
      if (opcode === 0x1) {
        if (!fin) {
          this._fragOpcode = 0x1;
          this._fragChunks = [payload];
          this._fragBytes = payload.length;
        } else {
          this._dispatchText(payload.toString("utf8"));
        }
        continue;
      }
      // Binary or unsupported opcode
      if (opcode === 0x2) continue;
      return this.close(1003);
    }
  }

  _dispatchText(text) {
    try {
      const msg = JSON.parse(text);
      if (msg && typeof msg === "object") this._onMessage?.(this, msg);
    } catch {
      this.sendJson({ type: "error", error: "Invalid JSON frame" });
    }
  }
}

export class MenoWsServer {
  constructor({
    path = "/api/v1/ws",
    allowRequest,
    onConnect,
    onMessage,
    onClose,
    pingMs = 25000,
    maxClients = 200,
    maxPerIp = 8,
  } = {}) {
    this.path = path;
    this.allowRequest = allowRequest;
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.maxClients = maxClients;
    this.maxPerIp = maxPerIp;
    this.maxUpgradesPerMin = 30;
    this._upgradeHits = new Map();
    this.clients = new Set();
    this._pingTimer = setInterval(() => {
      for (const c of this.clients) c.ping();
      this.forgetOldUpgrades();
    }, pingMs);
    this._pingTimer.unref?.();
  }

  forgetOldUpgrades(now = Date.now()) {
    for (const [ip, times] of this._upgradeHits) if (times.at(-1) <= now - 60_000) this._upgradeHits.delete(ip);
  }

  attach(httpServer) {
    httpServer.on("upgrade", (req, socket, head) => {
      let pathname;
      try {
        pathname = new URL(req.url, "http://localhost").pathname;
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }
      if (pathname !== this.path) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!isAllowedUpgrade(req, this.allowRequest)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const ip = clientIp(req);
      if (isWebMode() || process.env.MENO_RATE_LIMIT === "1") {
        const now = Date.now();
        const recent = (this._upgradeHits.get(ip) || []).filter((t) => t > now - 60_000);
        if (recent.length >= this.maxUpgradesPerMin) {
          this._upgradeHits.set(ip, recent);
          socket.write("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\n\r\n");
          socket.destroy();
          return;
        }
        recent.push(now);
        this._upgradeHits.set(ip, recent);
      }
      let ipCount = 0;
      for (const c of this.clients) if (c.ip === ip) ipCount++;
      const maxPerIp = isLimitedTest() ? Math.min(this.maxPerIp, DEMO_LIMITS.maxWsPerIp) : this.maxPerIp;
      if (this.clients.size >= this.maxClients || ipCount >= maxPerIp) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.setNoDelay?.(true);
      const client = new WsClient(
        socket,
        (c, msg) => this.onMessage?.(c, msg),
        (c) => {
          this.clients.delete(c);
          this.onClose?.(c);
        },
      );
      client.ip = ip;
      this.clients.add(client);
      this.onConnect?.(client);
      if (head?.length) client._onData(head);
    });
  }

  broadcastJson(obj) {
    for (const c of this.clients) c.sendJson(obj);
  }

  stats() {
    return { clients: this.clients.size };
  }

  close() {
    clearInterval(this._pingTimer);
    for (const c of [...this.clients]) c.close(1001);
    this.clients.clear();
  }
}
