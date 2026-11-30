import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { LobbyRoom } from "./rooms/LobbyRoom.js";
import { KitchenRoom } from "./rooms/KitchenRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";

const server = defineServer({
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    // The shared lobby: joinOrCreate("lobby", { token, name, pfp, title, avatar, pose }).
    // LOBBY_MAX_CLIENTS per room; full lobbies spill into a fresh one.
    lobby: defineRoom(LobbyRoom),
    // One private room per team (1..4 seats), created by the lobby when a pad starts; joined
    // with joinById(roomId, { ticket, ... }).
    kitchen: defineRoom(KitchenRoom),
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
