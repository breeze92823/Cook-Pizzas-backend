import { Room, Client, CloseCode, ServerError } from "colyseus";
import { randomUUID } from "node:crypto";
import { KitchenState, OvenSlot } from "./schema/PizzeriaState.js";
import {
  KITCHEN_JOIN_SECONDS,
  OVEN_BAKE_MAX_S,
  OVEN_BAKE_MIN_S,
  OVEN_LOAD_S,
  OVEN_OVERBAKE,
  OVEN_OVERDONE_S,
  OVEN_PERFECT_S,
  OVEN_RESERVE_S,
  OVEN_TICK_MS,
  OVEN_UNLOAD_S,
  PREP_STAGES,
  RECONNECT_SECONDS,
  SALE_MIN_MS,
  TEAM_GOAL_PER_SEAT,
  TEAM_SIZE_MAX,
} from "../constants.js";
import { applyAvatar, applyOutfit, applyHat, applyPose, applyTitle, makePlayer, str, type JoinOptions } from "../players.js";

interface OvenLoadMsg {
  slot?: unknown;
  tag?: unknown;
  golden?: unknown;
  recipe?: unknown;
  prepTime?: unknown;
  bake?: unknown;
}
const TAG_PATTERN = /^[A-Za-z0-9_-]{1,24}$/;
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

function clearSlot(s: OvenSlot) {
  s.state = "idle";
  s.t = 0;
  s.tag = s.owner = s.ownerName = s.puller = s.pullerName = "";
  s.golden = s.burnt = false;
  s.recipe = "plain";
  s.prepTime = s.bakeScore = s.reserve = 0;
}

// One step of a slot's timeline (exported for tests). Returns "burnt" when it burnt this step.
export function stepSlot(s: OvenSlot, dt: number): "burnt" | "" {
  if (s.state === "idle") return "";
  s.t += dt;
  if (s.state === "load" && s.t >= OVEN_LOAD_S) {
    s.state = "bake";
    s.t = 0;
  } else if (s.state === "bake" && s.t >= s.bake) {
    s.state = "done";
    s.t = 0;
  } else if (s.state === "done" && s.t >= OVEN_OVERDONE_S) {
    s.state = "unload";
    s.t = 0;
    s.burnt = true;
    s.bakeScore = 0;
    s.puller = s.pullerName = "";
    return "burnt";
  } else if (s.state === "unload" && s.t >= OVEN_UNLOAD_S) {
    s.state = "ready";
    s.t = 0;
    s.reserve = OVEN_RESERVE_S;
  } else if (s.state === "ready") s.reserve = Math.max(0, s.reserve - dt);
  return "";
}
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
    // The stage of the pizza on this chef's prep spot, so teammates see it on the island.
    prepStage: (client: Client, msg: { stage?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p && typeof msg?.stage === "string" && PREP_STAGES.includes(msg.stage)) p.prep = msg.stage;
    },
    // --- The shared oven --------------------------------------------------------------------------
    // Put a cheesed pizza into an empty slot. Refused (`ovenRefused` { kind: "load", tag }) when the
    // slot is taken meanwhile; the client gets its pizza back.
    ovenLoad: (client: Client, msg: OvenLoadMsg) => {
      const p = this.state.players.get(client.sessionId);
      const s = this.slotOf(msg?.slot);
      const tag = typeof msg?.tag === "string" && TAG_PATTERN.test(msg.tag) ? msg.tag : "";
      if (!p || !tag) return;
      if (!s || s.state !== "idle") return client.send("ovenRefused", { kind: "load", tag });
      clearSlot(s);
      s.tag = tag;
      s.owner = client.sessionId;
      s.ownerName = p.name;
      s.golden = msg.golden === true;
      s.recipe = str(msg.recipe, 24) || "plain";
      s.prepTime = num(msg.prepTime, 0, 3600, 0);
      s.bake = num(msg.bake, OVEN_BAKE_MIN_S, OVEN_BAKE_MAX_S, 6);
      s.state = "load";
    },
    // Anyone may pull a done pizza (a teammate saves it from burning). Tells everyone who did.
    ovenPull: (client: Client, msg: { slot?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      const s = this.slotOf(msg?.slot);
      if (!p || !s || s.state !== "done") return;
      s.bakeScore = s.t <= OVEN_PERFECT_S ? 1 : OVEN_OVERBAKE;
      s.puller = client.sessionId;
      s.pullerName = p.name;
      s.state = "unload";
      s.t = 0;
      this.broadcast("ovenPulled", { slot: msg.slot, tag: s.tag, owner: s.owner, ownerName: s.ownerName, by: s.puller, byName: s.pullerName, score: s.bakeScore });
    },
    // Take a ready pizza off the shelf: its owner any time, anyone once the reserve ran out (or the
    // owner left). The taker gets `ovenTaken` with the pizza; others see the slot go idle.
    ovenTake: (client: Client, msg: { slot?: unknown }) => {
      const s = this.slotOf(msg?.slot);
      if (!this.state.players.has(client.sessionId)) return;
      const ok = s && s.state === "ready" && (s.owner === client.sessionId || s.reserve <= 0 || !this.state.players.has(s.owner));
      if (!s || !ok) return client.send("ovenRefused", { kind: "take", slot: msg?.slot, tag: s?.tag ?? "" });
      client.send("ovenTaken", { slot: msg.slot, tag: s.tag, owner: s.owner, ownerName: s.ownerName, golden: s.golden, recipe: s.recipe, prepTime: s.prepTime, bakeScore: s.bakeScore, burnt: s.burnt });
      clearSlot(s);
    },
  };
  private slotOf(i: unknown): OvenSlot | undefined {
    return Number.isInteger(i) ? this.state.ovens[i as number] : undefined;
  }
  private tickOvens(dt: number) {
    this.state.ovens.forEach((s, i) => {
      if (stepSlot(s, dt) === "burnt") this.broadcast("ovenPulled", { slot: i, tag: s.tag, owner: s.owner, ownerName: s.ownerName, by: "", byName: "", score: 0, burnt: true });
    });
  }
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
    for (let i = 0; i < size; i++) this.state.ovens.push(new OvenSlot());
    this.clock.setInterval(() => this.tickOvens(OVEN_TICK_MS / 1000), OVEN_TICK_MS);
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
    // the lowest free seat = this chef's prep spot on the island
    const taken = new Set<number>();
    this.state.players.forEach((o) => taken.add(o.seat));
    for (let s = 0; s < TEAM_SIZE_MAX; s++) {
      if (!taken.has(s)) {
        p.seat = s;
        break;
      }
    }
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
    // their pizzas on the shelf are anyone's now
    this.state.ovens.forEach((s) => {
      if (s.owner === client.sessionId) s.reserve = 0;
    });
    if (this.introSkips.delete(client.sessionId) || this.introSkips.size) this.broadcastSkips();
    if (this.state.players.size === 0) void this.disconnect();
  }
}
