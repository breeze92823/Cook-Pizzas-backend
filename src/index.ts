import { listen } from "@colyseus/tools";

import app from "./app.config.js";

// Listens on PORT (Bloxity hosting injects it; 2567 locally). Colyseus drains rooms on SIGTERM,
// which Bloxity sends on deploy / scale-down.
listen(app);
