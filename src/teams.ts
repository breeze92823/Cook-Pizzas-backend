import type { Client, Room } from "colyseus";
import { randomUUID } from "node:crypto";
import { OvenSlot, TeamState, type LobbyState } from "./rooms/schema/PizzeriaState.js";
import {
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
  SALE_MIN_MS,
  TEAM_GOAL_PER_SEAT,
} from "./constants.js";
import { str } from "./players.js";

// Teams cook INSIDE the lobby room. Bloxity's matchmaker relays every connection to one room (a
// room the server makes itself, or one a client creates through a second resolveEndpoint, answers
// "room not found"), so a pad team never moves to a room of its own: each member gets
// PlayerState.team, clients draw only their own team in the kitchen, and the team's shared state
// (TeamState: oven, goal) lives in LobbyState.teams. Team messages go to the team's members only.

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

// Not synced: who is on each team, their intro skip votes, the sale rate limit.
interface TeamInfo {
  members: Set<string>;
  skips: Set<string>;
}

export class Teams {
  private info = new Map<string, TeamInfo>();
  private lastSale = new Map<string, number>();

  constructor(private room: Room<{ state: LobbyState }>) {}

  // Starts the oven clock (from the room's onCreate).
  install() {
    this.room.clock.setInterval(() => this.tickOvens(OVEN_TICK_MS / 1000), OVEN_TICK_MS);
  }

  private get state() {
    return this.room.state;
  }

  // The team a player cooks with: { id, team, info } or undefined when on the street.
  private of(sid: string) {
    const p = this.state.players.get(sid);
    const id = p?.team || "";
    const team = id ? this.state.teams.get(id) : undefined;
    const info = id ? this.info.get(id) : undefined;
    return p && team && info ? { p, id, team, info } : undefined;
  }

  // Sends to every member of a team still in the room.
  private send(id: string, type: string, msg: unknown) {
    const info = this.info.get(id);
    if (!info) return;
    for (const c of this.room.clients) if (info.members.has(c.sessionId)) c.send(type, msg);
  }

  // A pad started: the members (sessionIds, owner first) become a team. Returns its id.
  start(members: string[]): string {
    const id = randomUUID();
    const team = new TeamState();
    team.size = members.length;
    team.goalCount = TEAM_GOAL_PER_SEAT * members.length;
    for (let i = 0; i < members.length; i++) team.ovens.push(new OvenSlot());
    this.state.teams.set(id, team);
    this.info.set(id, { members: new Set(members), skips: new Set() });
    members.forEach((sid, k) => {
      const p = this.state.players.get(sid);
      if (!p) return;
      p.team = id;
      p.seat = k;
      p.prep = "";
    });
    return id;
  }

  inTeam(sid: string) {
    return !!this.state.players.get(sid)?.team;
  }

  // Back to the street (LOBBY button `leaveTeam`, or gone for good). The last one out ends the team.
  leave(sid: string) {
    const t = this.of(sid);
    const p = this.state.players.get(sid);
    if (p) {
      p.team = "";
      p.seat = -1;
      p.prep = "";
    }
    this.lastSale.delete(sid);
    if (!t) return;
    t.info.members.delete(sid);
    // their pizzas on the shelf are anyone's now
    t.team.ovens.forEach((s) => {
      if (s.owner === sid) s.reserve = 0;
    });
    if (t.info.members.size === 0) {
      this.state.teams.delete(t.id);
      this.info.delete(t.id);
      return;
    }
    if (t.info.skips.delete(sid) || t.info.skips.size) this.sendSkips(t.id);
  }

  private sendSkips(id: string) {
    const info = this.info.get(id);
    if (info) this.send(id, "introSkip", { votes: info.skips.size, total: info.members.size });
  }

  private slotOf(team: TeamState, i: unknown): OvenSlot | undefined {
    return Number.isInteger(i) ? team.ovens[i as number] : undefined;
  }

  private tickOvens(dt: number) {
    this.state.teams.forEach((team, id) => {
      team.ovens.forEach((s, i) => {
        if (stepSlot(s, dt) === "burnt") this.send(id, "ovenPulled", { slot: i, tag: s.tag, owner: s.owner, ownerName: s.ownerName, by: "", byName: "", score: 0, burnt: true });
      });
    });
  }

  // The lobby's team messages (merged into LobbyRoom.messages).
  messages = {
    // Back to the street (the kitchen's LOBBY button).
    leaveTeam: (client: Client) => this.leave(client.sessionId),
    // A member sold a pizza: counts toward the team goal (rate-limited). Reaching it sends the
    // team `teamGoal` { count } once.
    sale: (client: Client) => {
      const t = this.of(client.sessionId);
      const now = this.room.clock.currentTime;
      if (!t || now - (this.lastSale.get(client.sessionId) ?? -1e9) < SALE_MIN_MS) return;
      this.lastSale.set(client.sessionId, now);
      if (t.team.goalDone >= t.team.goalCount) return;
      t.team.goalDone++;
      if (t.team.goalDone >= t.team.goalCount) this.send(t.id, "teamGoal", { count: t.team.goalCount });
    },
    // A member voted to skip the intro cutscene: the team gets the count; the client skips once
    // every member voted.
    skipIntro: (client: Client) => {
      const t = this.of(client.sessionId);
      if (!t) return;
      t.info.skips.add(client.sessionId);
      this.sendSkips(t.id);
    },
    // The stage of the pizza on this chef's prep spot, so teammates see it on the island.
    prepStage: (client: Client, msg: { stage?: unknown }) => {
      const t = this.of(client.sessionId);
      if (t && typeof msg?.stage === "string" && PREP_STAGES.includes(msg.stage)) t.p.prep = msg.stage;
    },
    // --- The shared oven ----------------------------------------------------------------------
    // Put a cheesed pizza into an empty slot. Refused (`ovenRefused` { kind: "load", tag }) when
    // the slot is taken meanwhile; the client gets its pizza back.
    ovenLoad: (client: Client, msg: OvenLoadMsg) => {
      const t = this.of(client.sessionId);
      const tag = typeof msg?.tag === "string" && TAG_PATTERN.test(msg.tag) ? msg.tag : "";
      if (!t || !tag) return;
      const s = this.slotOf(t.team, msg?.slot);
      if (!s || s.state !== "idle") return client.send("ovenRefused", { kind: "load", tag });
      clearSlot(s);
      s.tag = tag;
      s.owner = client.sessionId;
      s.ownerName = t.p.name;
      s.golden = msg.golden === true;
      s.recipe = str(msg.recipe, 24) || "plain";
      s.prepTime = num(msg.prepTime, 0, 3600, 0);
      s.bake = num(msg.bake, OVEN_BAKE_MIN_S, OVEN_BAKE_MAX_S, 6);
      s.state = "load";
    },
    // Anyone on the team may pull a done pizza (a teammate saves it from burning). Tells the team
    // who did.
    ovenPull: (client: Client, msg: { slot?: unknown }) => {
      const t = this.of(client.sessionId);
      const s = t && this.slotOf(t.team, msg?.slot);
      if (!t || !s || s.state !== "done") return;
      s.bakeScore = s.t <= OVEN_PERFECT_S ? 1 : OVEN_OVERBAKE;
      s.puller = client.sessionId;
      s.pullerName = t.p.name;
      s.state = "unload";
      s.t = 0;
      this.send(t.id, "ovenPulled", { slot: msg.slot, tag: s.tag, owner: s.owner, ownerName: s.ownerName, by: s.puller, byName: s.pullerName, score: s.bakeScore });
    },
    // Take a ready pizza off the shelf: its owner any time, anyone on the team once the reserve ran
    // out (or the owner left). The taker gets `ovenTaken` with the pizza; the others see it go idle.
    ovenTake: (client: Client, msg: { slot?: unknown }) => {
      const t = this.of(client.sessionId);
      if (!t) return;
      const s = this.slotOf(t.team, msg?.slot);
      const ok = s && s.state === "ready" && (s.owner === client.sessionId || s.reserve <= 0 || !t.info.members.has(s.owner));
      if (!s || !ok) return client.send("ovenRefused", { kind: "take", slot: msg?.slot, tag: s?.tag ?? "" });
      client.send("ovenTaken", { slot: msg.slot, tag: s.tag, owner: s.owner, ownerName: s.ownerName, golden: s.golden, recipe: s.recipe, prepTime: s.prepTime, bakeScore: s.bakeScore, burnt: s.burnt });
      clearSlot(s);
    },
  };
}
