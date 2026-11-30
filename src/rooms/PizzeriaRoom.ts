import { Room, Client, CloseCode } from "colyseus";
import { PizzeriaState, PlayerState, PadState } from "./schema/PizzeriaState.js";
import {
  AVATAR_MAX_LEN,
  FRIENDS_MAX,
  ID_PATTERN,
  NAME_MAX,
  PAD_COUNT,
  PAD_PICK_SECONDS,
  PAD_QUEUE_SECONDS,
  PAD_START_SECONDS,
  PFP_MAX_LEN,
  POSE_BOUNDS,
  RECONNECT_SECONDS,
  ROOM_MAX_CLIENTS,
  TEAM_SIZE_MAX,
  TITLE_MAX,
  USER_ID_MAX,
  ZONES,
} from "../constants.js";
import { verifyToken } from "../auth.js";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const pfpOf = (v: unknown) => (typeof v === "string" && v.length <= PFP_MAX_LEN && /^https?:\/\//i.test(v) ? v : "");

interface JoinOptions {
  token?: unknown; // Legion.SDK.auth.getToken(): the only way to be signed in
  name?: unknown; // guest display name (Bloxity guest identity, "Comet42")
  pfp?: unknown; // guest profile picture
  title?: unknown;
  avatar?: unknown;
  pose?: unknown;
}

/**
 * The Cook Pizzas room: up to ROOM_MAX_CLIENTS (4) players share the lobby and the kitchen.
 * Clients join through the Bloxity matchmaker with joinOrCreate("pizzeria", { token, ... }).
 * Movement and looks are relayed (bounded, client-authoritative, purely cosmetic); identity is
 * verified with the Bloxity API (auth.ts); the lobby team pads are run here so every player
 * sees the same queue and the team enters the kitchen together (`start`).
 */
export class PizzeriaRoom extends Room<{ state: PizzeriaState }> {
  state = new PizzeriaState();
  maxClients = ROOM_MAX_CLIENTS;

  // Per pad: when the current phase ends (room clock ms), and the owner's friend ids
  // (friends-only pads). Not synced: friend lists are private.
  private endsAt: number[] = [];
  private friends: Set<string>[] = [];

  messages = {
    // ~10/s: { x, y, z, yaw, speed, vy, grounded, zone, hold }.
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) this.applyPose(client.sessionId, p, msg);
    },
    // { avatar }: the Bloxity look JSON (opaque, length-capped), resent on every customizer change.
    avatar: (client: Client, msg: { avatar?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      const a = msg?.avatar;
      if (p && typeof a === "string" && a.length <= AVATAR_MAX_LEN) p.avatar = a;
    },
    // { title }: the role shown over the name tag.
    title: (client: Client, msg: { title?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p) p.title = str(msg?.title, TITLE_MAX);
    },
    // A sign-in / sign-out after joining: { token, name, pfp }. Re-verified like a join.
    identify: (client: Client, msg: JoinOptions) => {
      const p = this.state.players.get(client.sessionId);
      if (p) void this.identify(client.sessionId, p, msg);
    },

    // --- Lobby team pads ---
    // Stepped onto pad `pad` (0..PAD_COUNT-1). Answers `padRefused` { pad, reason } when the
    // player cannot join it ("full" | "friends" | "busy" | "kitchen").
    padEnter: (client: Client, msg: { pad?: unknown }) => this.padEnter(client, msg?.pad),
    // Stepped off / pressed Leave.
    padLeave: (client: Client) => this.leavePad(client.sessionId),
    // Owner only: { size } 1..TEAM_SIZE_MAX.
    padSize: (client: Client, msg: { size?: unknown }) => this.padSize(client.sessionId, msg?.size),
    // Owner only: { on, friends: [userId] } (the owner's Bloxity friends, client-side SDK list).
    padFriends: (client: Client, msg: { on?: unknown; friends?: unknown }) => this.padFriends(client.sessionId, msg),
  };

  onCreate() {
    for (let i = 0; i < PAD_COUNT; i++) {
      this.state.pads.push(new PadState());
      this.endsAt.push(0);
      this.friends.push(new Set());
    }
    this.clock.setInterval(() => this.tickPads(), 250);
  }

  onJoin(client: Client, options?: JoinOptions) {
    const p = new PlayerState();
    p.name = str(options?.name, NAME_MAX) || "Guest";
    p.pfp = pfpOf(options?.pfp);
    p.title = str(options?.title, TITLE_MAX);
    if (typeof options?.avatar === "string" && options.avatar.length <= AVATAR_MAX_LEN) p.avatar = options.avatar;
    this.applyPose(client.sessionId, p, options?.pose);
    this.state.players.set(client.sessionId, p);
    // The player is drawn at once as a guest; the verified identity lands when the API answers.
    void this.identify(client.sessionId, p, options ?? {});
  }

  // A deliberate leave drops the player at once; a dropped connection keeps the seat for
  // RECONNECT_SECONDS (the client reconnects with room.reconnectionToken).
  async onLeave(client: Client, code?: number) {
    this.leavePad(client.sessionId);
    if (code !== CloseCode.CONSENTED) {
      try {
        await this.allowReconnection(client, RECONNECT_SECONDS);
        return;
      } catch {
        // Gone for good.
      }
    }
    this.state.players.delete(client.sessionId);
  }

  private async identify(sessionId: string, p: PlayerState, opts: JoinOptions) {
    const user = await verifyToken(opts?.token);
    if (this.state.players.get(sessionId) !== p) return; // left meanwhile
    if (user) {
      p.userId = user.id.slice(0, USER_ID_MAX);
      p.signedIn = true;
      p.name = (user.displayName || user.username || "Player").slice(0, NAME_MAX);
      p.pfp = pfpOf(user.pfp) || p.pfp;
    } else {
      p.userId = "";
      p.signedIn = false;
      const name = str(opts?.name, NAME_MAX);
      if (name) p.name = name;
      const pfp = pfpOf(opts?.pfp);
      if (pfp) p.pfp = pfp;
    }
  }

  private applyPose(sessionId: string, p: PlayerState, msg: unknown) {
    if (!msg || typeof msg !== "object") return;
    const m = msg as Record<string, unknown>;
    const b = POSE_BOUNDS;
    if (finite(m.x)) p.x = clamp(m.x, -b.xz, b.xz);
    if (finite(m.y)) p.y = clamp(m.y, b.yMin, b.yMax);
    if (finite(m.z)) p.z = clamp(m.z, -b.xz, b.xz);
    if (finite(m.yaw)) p.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
    if (finite(m.speed)) p.speed = clamp(m.speed, 0, b.speed);
    if (finite(m.vy)) p.vy = clamp(m.vy, -b.vy, b.vy);
    if (typeof m.grounded === "boolean") p.grounded = m.grounded;
    if (typeof m.hold === "string" && ID_PATTERN.test(m.hold)) p.hold = m.hold;
    if (typeof m.zone === "string" && (ZONES as readonly string[]).includes(m.zone) && m.zone !== p.zone) {
      p.zone = m.zone;
      if (m.zone !== "lobby") this.leavePad(sessionId); // a team member who walked into the kitchen alone
    }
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
    if (!p || i < 0 || i >= PAD_COUNT) return;
    if (p.pad === i) return;
    const refuse = (reason: string) => client.send("padRefused", { pad: i, reason });
    if (p.zone !== "lobby") return refuse("kitchen");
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

  // Sends the team in: every member gets `start` { pad, team, members } and enters the kitchen.
  private startPad(i: number) {
    const pad = this.state.pads[i];
    const team = `${this.roomId}-${i}-${Math.floor(this.clock.currentTime)}`;
    const members = [...pad.members];
    for (const sid of members) {
      const p = this.state.players.get(sid);
      if (p) p.team = team;
      const c = this.clients.find((c) => c.sessionId === sid);
      c?.send("start", { pad: i, team, members });
    }
    this.setPhase(i, "starting", PAD_START_SECONDS);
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
        const c = this.clients.find((c) => c.sessionId === pad.owner);
        c?.send("padRefused", { pad: i, reason: "timeout" });
        this.resetPad(i);
      } else if (pad.phase === "queue") this.startPad(i); // go with whoever is in
      else if (pad.phase === "starting") this.resetPad(i);
    }
  }
}
