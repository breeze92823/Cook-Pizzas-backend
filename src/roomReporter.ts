import { matchMaker } from "colyseus";

// Bloxity "Open Rooms" (docs.bloxity.io, "Show your live rooms"): the game page lists a game's live
// rooms with a Join button only when the game server reports them. Every REPORT_EVERY_MS this pod
// posts all its rooms (matchMaker.query) to the matchmaker:
//   POST {MATCHMAKER_REPORT_URL}/{BLOXITY_GAME_ID}/rooms
//   Authorization: Bearer {BLOXITY_REPORT_TOKEN}
//   { podName, players, rooms: [{ colyseusRoomId, name, clients, maxClients, locked, private, started, metadata }] }
// Every room is sent (also the private team kitchens and full / locked rooms): the matchmaker counts
// the pod's players from them and itself never lists private rooms. Join opens the game with
// ?roomId=<colyseusRoomId>; the client (src/bloxity.js locateRoom) finds that room's pod and joins it.
// Outside a Bloxity deployment (any of the three variables missing) this does nothing.

const REPORT_EVERY_MS = 2000;
const TIMEOUT_MS = 4000;

let timer: NodeJS.Timeout | null = null;

export function installRoomReporter(): void {
  if (timer) return;
  const base = (process.env.MATCHMAKER_REPORT_URL || "").replace(/\/+$/, "");
  const token = process.env.BLOXITY_REPORT_TOKEN || "";
  const gameId = process.env.BLOXITY_GAME_ID || "";
  if (!base || !token || !gameId) {
    const missing = [!base && "MATCHMAKER_REPORT_URL", !token && "BLOXITY_REPORT_TOKEN", !gameId && "BLOXITY_GAME_ID"].filter(Boolean);
    console.info(`[rooms] Open Rooms reporter off (not set: ${missing.join(", ")})`);
    return;
  }
  const podName = process.env.POD_NAME || process.env.HOSTNAME || "";
  const url = `${base}/${encodeURIComponent(gameId)}/rooms`;
  let warned = false;

  const report = async () => {
    try {
      const listed = await matchMaker.query({});
      const rooms = listed.map((r) => ({
        colyseusRoomId: r.roomId,
        name: r.name,
        clients: r.clients,
        maxClients: r.maxClients,
        locked: !!r.locked,
        private: !!r.private,
        started: !!(r.metadata as Record<string, unknown> | undefined)?.started,
        metadata: r.metadata ?? {},
      }));
      const players = rooms.reduce((n, r) => n + (r.clients || 0), 0);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ podName, players, rooms }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok && !warned) {
        warned = true;
        console.warn(`[rooms] Open Rooms report answered HTTP ${res.status}`);
      } else if (res.ok) warned = false;
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn("[rooms] Open Rooms report failed", (err as Error)?.message ?? err);
      }
    }
  };

  console.info(`[rooms] Open Rooms reporter on (${url}, pod ${podName || "?"})`);
  void report();
  timer = setInterval(() => void report(), REPORT_EVERY_MS);
  timer.unref();
}

export function stopRoomReporter(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
