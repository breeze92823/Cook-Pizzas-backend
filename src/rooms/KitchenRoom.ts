import { Room, Client, CloseCode, ServerError } from "colyseus";
import { randomUUID } from "node:crypto";
import { KitchenState } from "./schema/PizzeriaState.js";
import { KITCHEN_JOIN_SECONDS, RECONNECT_SECONDS, SALE_MIN_MS, TEAM_GOAL_PER_SEAT, TEAM_SIZE_MAX } from "../constants.js";
import { applyAvatar, applyOutfit, applyHat, applyPose, applyTitle, makePlayer, type JoinOptions } from "../players.js";
import { SaveKeeper } from "../saves.js";

export interface KitchenOptions {
  size?: unknown; // seats = the team size picked on the pad (1..TEAM_SIZE_MAX)
  tickets?: unknown; // one per team member; joining needs one of them
}

// One ticket per team member, made by the lobby (LobbyRoom.startTeam).
export function makeTickets(n: number): string[] {
  return Array.from({ length: n }, () => randomUUID());
}

/**
 * One team's private pizzeria. The lobby creates it with matchMaker.createRoom("kitchen",
 * { size, tickets }) when a pad starts and sends each member { roomId, ticket }; the client joins
 * with joinById(roomId, { ticket, token, ... }) through the same matchmaker endpoint (same pod).
 * Private (never listed, no joinOrCreate), maxClients = team size, and a join without a valid
 * ticket is refused, so strangers never drop in. Closes when empty, or when nobody arrives within
 * KITCHEN_JOIN_SECONDS.
 */
export class KitchenRoom extends Room<{ state: KitchenState }> {
  state = new KitchenState();
  // ticket -> sessionId that used it ("" = unused). A ticket whose player left for good frees up,
  // so a member who dropped can come back with it.
  private tickets = new Map<string, string>();
  // Colyseus disposes an empty room after a refused join; the team's seats must survive a
  // stranger's attempt, so this room closes itself: when the last member leaves, or when nobody
  // came within KITCHEN_JOIN_SECONDS.
  autoDispose = false;

  // Server saves (saves.ts): loaded on every join, written on `saveProgress`.
  private saves = new SaveKeeper(this, "KitchenRoom");

  messages = {
    ready: (client: Client) => this.saves.onReady(client),
    saveProgress: (client: Client, msg: { save?: unknown }) => this.saves.onSave(client, msg),
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    avatar: (client: Client, msg: { avatar?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg?.avatar);
    },
    title: (client: Client, msg: { title?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyTitle(p, msg?.title);
    },
    identify: (client: Client, msg: JoinOptions) => {
      const p = this.state.players.get(client.sessionId);
      if (p) void this.saves.identifyAndLoad(client.sessionId, p, msg);
    },
    hat: (client: Client, msg: { hat?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyHat(p, msg?.hat);
    },
    outfit: (client: Client, msg: { outfit?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyOutfit(p, msg?.outfit);
    },
    // A member sold a pizza: counts toward the team goal (rate-limited). Reaching it sends
    // everyone `teamGoal` { count } once.
    sale: (client: Client) => {
      const now = this.clock.currentTime;
      if (!this.state.players.has(client.sessionId) || now - (this.lastSale.get(client.sessionId) ?? -1e9) < SALE_MIN_MS) return;
      this.lastSale.set(client.sessionId, now);
      if (this.state.goalDone >= this.state.goalCount) return;
      this.state.goalDone++;
      if (this.state.goalDone >= this.state.goalCount) this.broadcast("teamGoal", { count: this.state.goalCount });
    },
    // A member voted to skip the intro cutscene: everyone gets the count; the client skips once
    // every chef in the room voted.
    skipIntro: (client: Client) => {
      if (!this.state.players.has(client.sessionId)) return;
      this.introSkips.add(client.sessionId);
      this.broadcastSkips();
    },
  };
  private lastSale = new Map<string, number>();
  private introSkips = new Set<string>();
  private broadcastSkips() {
    this.broadcast("introSkip", { votes: this.introSkips.size, total: this.state.players.size });
  }

  async onCreate(options: KitchenOptions) {
    const size = Number.isInteger(options?.size) ? Math.min(TEAM_SIZE_MAX, Math.max(1, options.size as number)) : 1;
    this.maxClients = size;
    this.state.size = size;
    this.state.goalCount = TEAM_GOAL_PER_SEAT * size;
    if (Array.isArray(options?.tickets)) for (const t of options.tickets.slice(0, size)) if (typeof t === "string" && t) this.tickets.set(t, "");
    await this.setPrivate(true);
    this.clock.setTimeout(() => {
      if (this.clients.length === 0) void this.disconnect();
    }, KITCHEN_JOIN_SECONDS * 1000);
  }

  onAuth(_client: Client, options: JoinOptions) {
    const t = options?.ticket;
    if (typeof t !== "string" || !this.tickets.has(t)) throw new ServerError(403, "not on this team");
    const holder = this.tickets.get(t);
    if (holder && this.state.players.has(holder)) throw new ServerError(403, "seat already taken");
    return true;
  }

  onJoin(client: Client, options: JoinOptions) {
    this.tickets.set(options.ticket as string, client.sessionId);
    const p = makePlayer(options);
    this.state.players.set(client.sessionId, p);
    void this.saves.identifyAndLoad(client.sessionId, p, options ?? {});
  }

  async onLeave(client: Client, code?: number) {
    if (code !== CloseCode.CONSENTED) {
      try {
        await this.allowReconnection(client, RECONNECT_SECONDS);
        return;
      } catch {
        // Gone for good.
      }
    }
    this.state.players.delete(client.sessionId);
    this.saves.forget(client.sessionId);
    if (this.introSkips.delete(client.sessionId) || this.introSkips.size) this.broadcastSkips();
    if (this.state.players.size === 0) void this.disconnect();
  }
}
