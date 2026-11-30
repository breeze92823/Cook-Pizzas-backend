import { Room, Client, CloseCode } from "colyseus";
import { randomUUID } from "node:crypto";
import { LobbyState, PadState } from "./schema/PizzeriaState.js";
import {
  FRIENDS_MAX,
  KITCHEN_OPEN_SECONDS,
  LOBBY_MAX_CLIENTS,
  PAD_COUNT,
  PAD_PICK_SECONDS,
  PAD_QUEUE_SECONDS,
  PAD_START_SECONDS,
  RECONNECT_SECONDS,
  TEAM_SIZE_MAX,
  USER_ID_MAX,
  WHERE_PATTERN,
  CLASS_SPIN_COUNTS,
  CLASS_SPIN_MIN_MS,
} from "../constants.js";
import { applyAvatar, applyOutfit, applyHat, applyPose, applyTitle, makePlayer, rollClass, type JoinOptions } from "../players.js";
import { SaveKeeper } from "../saves.js";
import { makeTickets } from "./KitchenRoom.js";

/**
 * The shared lobby (night street): up to LOBBY_MAX_CLIENTS players, joined through the Bloxity
 * matchmaker with joinOrCreate("lobby", { token, ... }). Everyone sees everyone; the team pads
 * run here. When a team starts (full, or the queue clock ran out) this room makes one ticket per
 * member and sends each member `start` { pad, team, ticket, size, members, host }. The host (first
 * member) also gets every ticket and creates the private `kitchen` room itself, through a freshly
 * resolved Bloxity endpoint (a room made here with matchMaker.createRoom has no matchmaker relay, so
 * the clients cannot reach it on Bloxity), then sends `kitchenOpen` { team, where }; the lobby
 * relays `kitchen` { team, where } to the others, who join it by id through its relay. No answer
 * within KITCHEN_OPEN_SECONDS (or `kitchenFailed` from the host) = `startFailed` { pad } to the rest.
 */
export class LobbyRoom extends Room<{ state: LobbyState }> {
  state = new LobbyState();
  maxClients = LOBBY_MAX_CLIENTS;

  // Per pad: when the current phase ends (room clock ms), and the owner's friend ids
  // (friends-only pads). Not synced: friend lists are private.
  private endsAt: number[] = [];
  private friends: Set<string>[] = [];

  // Server saves (saves.ts): loaded on every join, written on `saveProgress`.
  private saves = new SaveKeeper(this, "LobbyRoom");
  private lastSpin = new Map<string, number>();
  // Teams whose host is opening the kitchen: team id -> { pad, members (host first), timer }.
  private opening = new Map<string, { pad: number; members: string[]; timer: { clear(): void } }>();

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
    hat: (client: Client, msg: { hat?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyHat(p, msg?.hat);
    },
    outfit: (client: Client, msg: { outfit?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyOutfit(p, msg?.outfit);
    },
    // A sign-in / sign-out after joining: { token, name, pfp }. Re-verified like a join.
    identify: (client: Client, msg: JoinOptions) => {
      const p = this.state.players.get(client.sessionId);
      if (p) void this.saves.identifyAndLoad(client.sessionId, p, msg);
    },

    // Class spin (lobby Classes screen): { id, count 1 | 3 } -> `classSpinResult` { id, rolls }.
    // The server rolls so the odds are the published ones; the client pays the Wins.
    classSpin: (client: Client, msg: { id?: unknown; count?: unknown }) => {
      const sid = client.sessionId;
      const now = this.clock.currentTime;
      if (!this.state.players.has(sid) || now - (this.lastSpin.get(sid) ?? -1e9) < CLASS_SPIN_MIN_MS) return;
      const count = CLASS_SPIN_COUNTS.includes(msg?.count as number) ? (msg!.count as number) : 1;
      const id = Number.isInteger(msg?.id) ? (msg!.id as number) : 0;
      this.lastSpin.set(sid, now);
      client.send("classSpinResult", { id, rolls: Array.from({ length: count }, () => rollClass()) });
    },

    // --- Team pads ---
    // Stepped onto pad `pad` (0..PAD_COUNT-1). Answers `padRefused` { pad, reason } when the
    // player cannot join it ("full" | "friends" | "busy").
    padEnter: (client: Client, msg: { pad?: unknown }) => this.padEnter(client, msg?.pad),
    padLeave: (client: Client) => this.leavePad(client.sessionId),
    // Owner only: { size } 1..TEAM_SIZE_MAX.
    padSize: (client: Client, msg: { size?: unknown }) => this.padSize(client.sessionId, msg?.size),
    // Owner only: { on, friends: [userId] } (the owner's Bloxity friends, client-side SDK list).
    padFriends: (client: Client, msg: { on?: unknown; friends?: unknown }) => this.padFriends(client.sessionId, msg),
    // The solo PLAY pad / button: a 1-seat kitchen of your own.
    solo: (client: Client) => {
      if (!this.state.players.has(client.sessionId)) return;
      this.leavePad(client.sessionId);
      this.startTeam(-1, [client.sessionId]);
    },
    // The team's host created the kitchen: { team, where } ("<relayRoomId>~<roomId>", or the bare
    // room id in local dev). Relayed to the other members as `kitchen` { team, where }.
    kitchenOpen: (client: Client, msg: { team?: unknown; where?: unknown }) => {
      const t = this.hostTeam(client.sessionId, msg?.team);
      if (!t || typeof msg?.where !== "string" || !WHERE_PATTERN.test(msg.where)) return;
      this.closeTeam(String(msg.team));
      for (const sid of t.members.slice(1)) this.clients.find((c) => c.sessionId === sid)?.send("kitchen", { team: msg.team, where: msg.where });
    },
    // The host could not create the kitchen: the others cook offline.
    kitchenFailed: (client: Client, msg: { team?: unknown }) => {
      const t = this.hostTeam(client.sessionId, msg?.team);
      if (t) this.failTeam(String(msg!.team));
    },
  };

  private hostTeam(sid: string, team: unknown) {
    const t = typeof team === "string" ? this.opening.get(team) : undefined;
    return t && t.members[0] === sid ? t : undefined;
  }
  private closeTeam(team: string) {
    this.opening.get(team)?.timer.clear();
    this.opening.delete(team);
  }
  private failTeam(team: string) {
    const t = this.opening.get(team);
    if (!t) return;
    this.closeTeam(team);
    for (const sid of t.members.slice(1)) this.clients.find((c) => c.sessionId === sid)?.send("startFailed", { pad: t.pad });
  }

  onCreate() {
    for (let i = 0; i < PAD_COUNT; i++) {
      this.state.pads.push(new PadState());
      this.endsAt.push(0);
      this.friends.push(new Set());
    }
    this.clock.setInterval(() => this.tickPads(), 250);
  }

  onJoin(client: Client, options?: JoinOptions) {
    const p = makePlayer(options);
    this.state.players.set(client.sessionId, p);
    // Drawn at once as a guest; the verified identity lands when the API answers.
    void this.saves.identifyAndLoad(client.sessionId, p, options ?? {});
  }

  // Leaving for a kitchen is a deliberate leave (dropped at once); a dropped connection keeps the
  // seat for RECONNECT_SECONDS.
  async onLeave(client: Client, code?: number) {
    this.leavePad(client.sessionId);
    // A host that left without opening the kitchen: the rest of the team cooks offline.
    for (const [team, t] of this.opening) if (t.members[0] === client.sessionId) this.failTeam(team);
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
    this.lastSpin.delete(client.sessionId);
  }

  // --- Pads ---------------------------------------------------------------------------------
  private setPhase(i: number, phase: string, seconds: number) {
    const pad = this.state.pads[i];
    pad.phase = phase;
    pad.total = seconds;
    pad.seconds = seconds;
    this.endsAt[i] = this.clock.currentTime + seconds * 1000;
  }

  private resetPad(i: number) {
    const pad = this.state.pads[i];
    for (const sid of pad.members) {
      const p = this.state.players.get(sid);
      if (p && p.pad === i) p.pad = -1;
    }
    pad.members.clear();
    pad.owner = "";
    pad.size = 0;
    pad.friendsOnly = false;
    this.friends[i].clear();
    this.setPhase(i, "idle", 0);
  }

  private padEnter(client: Client, raw: unknown) {
    const sid = client.sessionId;
    const p = this.state.players.get(sid);
    const i = Number.isInteger(raw) ? (raw as number) : -1;
    if (!p || i < 0 || i >= PAD_COUNT || p.pad === i) return;
    const refuse = (reason: string) => client.send("padRefused", { pad: i, reason });
    const pad = this.state.pads[i];
    if (pad.phase === "starting" || pad.phase === "picking") return refuse("busy");
    if (pad.phase === "queue") {
      if (pad.members.length >= pad.size) return refuse("full");
      if (pad.friendsOnly && !(p.userId && this.friends[i].has(p.userId))) return refuse("friends");
    }
    this.leavePad(sid);
    p.pad = i;
    pad.members.push(sid);
    if (pad.phase === "idle") {
      pad.owner = sid;
      this.setPhase(i, "picking", PAD_PICK_SECONDS);
    } else if (pad.members.length >= pad.size) this.startPad(i);
  }

  private leavePad(sid: string) {
    const p = this.state.players.get(sid);
    for (let i = 0; i < this.state.pads.length; i++) {
      const pad = this.state.pads[i];
      const at = pad.members.indexOf(sid);
      if (at < 0 || pad.phase === "starting") continue;
      pad.members.splice(at, 1);
      if (p && p.pad === i) p.pad = -1;
      if (pad.members.length === 0) this.resetPad(i);
      else if (pad.owner === sid) {
        // The next member owns the pad; a friends-only list was the old owner's, so it opens up.
        pad.owner = pad.members[0];
        pad.friendsOnly = false;
        this.friends[i].clear();
      }
    }
  }

  private padSize(sid: string, raw: unknown) {
    const i = this.state.pads.findIndex((pad) => pad.owner === sid);
    if (i < 0 || !Number.isInteger(raw)) return;
    const size = raw as number;
    const pad = this.state.pads[i];
    if (size < 1 || size > TEAM_SIZE_MAX || (pad.phase !== "picking" && pad.phase !== "queue")) return;
    if (size < pad.members.length) return; // can't shrink below who is already in
    pad.size = size;
    if (pad.members.length >= size) return this.startPad(i);
    if (pad.phase === "picking") this.setPhase(i, "queue", PAD_QUEUE_SECONDS);
  }

  private padFriends(sid: string, msg: { on?: unknown; friends?: unknown }) {
    const i = this.state.pads.findIndex((pad) => pad.owner === sid);
    if (i < 0) return;
    const pad = this.state.pads[i];
    pad.friendsOnly = msg?.on === true;
    const set = this.friends[i];
    set.clear();
    if (pad.friendsOnly && Array.isArray(msg?.friends)) {
      for (const id of msg.friends.slice(0, FRIENDS_MAX)) if (typeof id === "string" && id && id.length <= USER_ID_MAX) set.add(id);
    }
  }

  private startPad(i: number) {
    const pad = this.state.pads[i];
    // A team that ran out of time goes with who's in: the kitchen has exactly one seat per member.
    const members = [...pad.members];
    this.setPhase(i, "starting", PAD_START_SECONDS);
    this.startTeam(i, members);
  }

  // Hands each member a ticket; the host (first member) gets them all and opens the kitchen
  // (see the class comment). `pad` -1 = solo.
  private startTeam(pad: number, members: string[]) {
    const tickets = makeTickets(members.length);
    const team = randomUUID();
    const timer = this.clock.setTimeout(() => this.failTeam(team), KITCHEN_OPEN_SECONDS * 1000);
    this.opening.set(team, { pad, members, timer });
    members.forEach((sid, k) => {
      const c = this.clients.find((c) => c.sessionId === sid);
      const host = k === 0;
      c?.send("start", { pad, team, ticket: tickets[k], size: members.length, members, host, ...(host ? { tickets } : {}) });
    });
  }

  private tickPads() {
    const now = this.clock.currentTime;
    for (let i = 0; i < this.state.pads.length; i++) {
      const pad = this.state.pads[i];
      if (pad.phase === "idle") continue;
      const left = Math.max(0, Math.ceil((this.endsAt[i] - now) / 1000));
      if (pad.seconds !== left) pad.seconds = left;
      if (now < this.endsAt[i]) continue;
      if (pad.phase === "picking") {
        // The owner never picked: free the pad (their client shows why).
        this.clients.find((c) => c.sessionId === pad.owner)?.send("padRefused", { pad: i, reason: "timeout" });
        this.resetPad(i);
      } else if (pad.phase === "queue") this.startPad(i); // go with whoever is in
      else if (pad.phase === "starting") this.resetPad(i);
    }
  }
}
