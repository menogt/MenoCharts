// Meno Engine entry point: coordinates SQLite storage, multiplexed WebSocket
// streaming, upstream collectors, provider registry, MT5 bridge, and /api/v1/* HTTP routes.

import { getMarketDb, closeAllMarketDbs } from "./db.js";
import { getStateDb, closeAllStateDbs } from "./state-db.js";
import { MenoWsServer } from "./ws-server.js";
import { StreamHub } from "./stream-hub.js";
import { createV1Handler } from "./http.js";
import { createBridgeController } from "./mt5-bridge.js";
import * as alerts from "../lib/alerts.js";

export function createEngine({ dataDir, rootDir, portFn, version, allowRequest, readBody, send, wsFactory, offline, onStateMoved } = {}) {
  const db = getMarketDb(dataDir);
  const stateDb = getStateDb(dataDir);
  const streamHub = new StreamHub({ db, ...(wsFactory ? { wsFactory } : {}), ...(offline !== undefined ? { offline } : {}) });
  const wsServer = new MenoWsServer({
    path: "/api/v1/ws",
    allowRequest,
    onMessage: (client, msg) => {
      streamHub.handleMessage(client, msg).catch((e) => {
        client.sendJson({ type: "error", error: e.message });
      });
    },
    onClose: (client) => streamHub.removeClient(client),
  });
  const bridgeController = createBridgeController({ rootDir, portFn });
  const unsubAlerts = alerts.onFire((event) => wsServer.broadcastJson({ type: "alert", event }));
  const handleHttp = createV1Handler({ db, stateDb, wsServer, streamHub, bridgeController, version, readBody, send, onStateMoved });

  return {
    db,
    stateDb,
    wsServer,
    streamHub,
    bridgeController,
    handleHttp,
    attach(httpServer) {
      wsServer.attach(httpServer);
      httpServer.once("close", () => {
        bridgeController.stop();
        streamHub.close();
        wsServer.close();
      });
    },
    close({ closeDbs = false } = {}) {
      unsubAlerts();
      bridgeController.stop();
      streamHub.close();
      wsServer.close();
      if (closeDbs) {
        alerts.stop();
        closeAllStateDbs();
        closeAllMarketDbs();
      }
    },
  };
}
