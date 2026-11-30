import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { PizzeriaRoom } from "./rooms/PizzeriaRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";

const server = defineServer({
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    // The client calls joinOrCreate("pizzeria", { token, name, pfp, title, avatar, pose }).
    // 4 players per room (ROOM_MAX_CLIENTS); full rooms spill into a fresh one.
    pizzeria: defineRoom(PizzeriaRoom),
  },

  express: (app) => {
    // Readiness/liveness probe required by Bloxity hosting: must answer fast.
    app.get("/health", (_req, res) => {
      res.sendStatus(200);
    });

    // Bloxity injects CLIENT_ORIGIN in deployed environments; wildcard for local dev.
    app.use(cors({ origin: process.env.CLIENT_ORIGIN || "*" }));

    // Dev-only tooling -- never exposed in production.
    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  },
});

export default server;
