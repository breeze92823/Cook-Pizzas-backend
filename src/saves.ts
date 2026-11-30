import type { Client } from "colyseus";
import { getPlayers, type PlayerDoc } from "./db.js";
import { sanitizeSave } from "./save.js";
import { recordProgress, totalsOf, type Totals } from "./leaderboards.js";
import { identify, type JoinOptions } from "./players.js";
import type { PlayerState } from "./rooms/schema/PizzeriaState.js";

// Server saves, shared by both rooms (lobby + kitchen): a player moving from the lobby to their
// team's kitchen (and back) is a new connection in another room, and each room loads the save
// again on join. The client (src/progress.js) treats a second load as a rejoin and pushes its own
// newer copy.
//
// Per session: the verified account id, whether its load has answered (saves before that would
// overwrite the stored progress with fresh defaults), and the totals of the save loaded / last
// accepted (leaderboard deltas). The load answer ("progress" | "noProgress" | "serverError") waits
// for the client's `ready`, so its handlers are bound when it arrives.
export class SaveKeeper {
  private accounts = new Map<string, string>();
  private loaded = new Set<string>();
  private totals = new Map<string, Totals | null>();
  // Bumped on every identity change, so a slow load for an old identity never lands.
  private loadGen = new Map<string, number>();
  private ready = new Set<string>();
  private held = new Map<string, [string, unknown]>();

  constructor(
    private room: { clients: Client[]; state: { players: { get(sid: string): PlayerState | undefined } } },
    private tag: string,
  ) {}

  private send(sid: string, type: string, payload: unknown): void {
    if (!this.ready.has(sid)) {
      this.held.set(sid, [type, payload]);
      return;
    }
    this.room.clients.find((c) => c.sessionId === sid)?.send(type, payload);
  }

  // `ready`: the client is listening for its load answer (sent once per connection).
  onReady(client: Client) {
    const sid = client.sessionId;
    this.ready.add(sid);
    const h = this.held.get(sid);
    if (h) {
      this.held.delete(sid);
      client.send(h[0], h[1]);
    }
  }

  // `saveProgress` { save: { profile, kitchen } } (throttled client-side, + on tab hide).
  // Signed-in players only; ignored until this session's load has answered.
  async onSave(client: Client, msg: { save?: unknown }) {
    const sid = client.sessionId;
    const p = this.room.state.players.get(sid);
    const userId = this.accounts.get(sid);
    if (!p || !userId || !this.loaded.has(sid)) return;
    const save = sanitizeSave(msg?.save);
    if (!save) return;
    const next = totalsOf(save);
    recordProgress(userId, this.totals.get(sid) ?? null, next);
    this.totals.set(sid, next);
    const players = getPlayers();
    if (!players) return;
    try {
      await players.updateOne(
        { _id: userId },
        { $set: { save, username: p.name || "Player", updatedAt: new Date() }, $setOnInsert: { version: 1 } },
        { upsert: true },
      );
    } catch (err) {
      console.warn(`[${this.tag}] saveProgress failed`, err);
    }
  }

  // Verifies who the player is (players.ts identify), then answers with that account's save.
  async identifyAndLoad(sid: string, p: PlayerState, opts: JoinOptions) {
    const gen = (this.loadGen.get(sid) ?? 0) + 1;
    this.loadGen.set(sid, gen);
    this.loaded.delete(sid); // no writes until this identity's save is read
    const current = () => this.room.state.players.get(sid) === p && this.loadGen.get(sid) === gen;
    await identify(p, opts, current);
    if (!current()) return; // left / re-identified meanwhile
    await this.load(sid, p, gen);
  }

  // "progress" { save } | "noProgress" (guest, new account, no database: the client keeps and
  // uploads its own) | "serverError" (the read failed: the client never saves this session, so the
  // stored save is never overwritten).
  private async load(sid: string, p: PlayerState, gen: number) {
    const userId = p.userId;
    if (userId) {
      // One saving session per account in this room: an older one (another tab) stops saving
      // ("serverError"), so two clients never race on the same save. It stays in the room.
      for (const [other, uid] of this.accounts) {
        if (other === sid || uid !== userId) continue;
        this.accounts.delete(other);
        this.loaded.delete(other);
        this.send(other, "serverError", {});
      }
      this.accounts.set(sid, userId);
    } else this.accounts.delete(sid);

    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn(`[${this.tag}] loadProgress failed`, err);
        this.send(sid, "serverError", {});
        return;
      }
    }
    if (this.room.state.players.get(sid) !== p || this.loadGen.get(sid) !== gen) return;
    this.loaded.add(sid);
    const save = sanitizeSave(doc?.save);
    this.totals.set(sid, save ? totalsOf(save) : null);
    if (save) this.send(sid, "progress", { save });
    else this.send(sid, "noProgress", {});
  }

  forget(sid: string) {
    this.accounts.delete(sid);
    this.loaded.delete(sid);
    this.totals.delete(sid);
    this.loadGen.delete(sid);
    this.ready.delete(sid);
    this.held.delete(sid);
  }
}
