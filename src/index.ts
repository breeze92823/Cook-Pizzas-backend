import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { flushLeaderboards, installScoreReporter } from "./leaderboards.js";
import { installRoomReporter } from "./roomReporter.js";

// Player saves (db.ts) connect before the room accepts players; connectDb() never throws (it
// degrades to "no persistence").
await connectDb();

// Listens on PORT (Bloxity hosting injects it; 2567 locally). Colyseus drains rooms on SIGTERM,
// which Bloxity sends on deploy / scale-down.
await listen(app);

// Bloxity "Open Rooms": this pod reports its live rooms every 2 s (a no-op outside a Bloxity deployment).
installRoomReporter();

// Leaderboards (a no-op without the injected BLOXITY_REPORT_TOKEN). On SIGTERM send what is queued.
installScoreReporter();
process.once("SIGTERM", () => void flushLeaderboards());
