import { AVATAR_MAX_LEN, CLASS_ODDS, EXCLUSIVE_CLASSES, ID_PATTERN, NAME_MAX, PFP_MAX_LEN, POSE_BOUNDS, TITLE_MAX, USER_ID_MAX } from "./constants.js";
import { verifyToken } from "./auth.js";
import { PlayerState } from "./rooms/schema/PizzeriaState.js";

// What both rooms (lobby, kitchen) do with a player: build them from the join options, verify who
// they are, and apply the relayed pose / look. Everything is bounded here; nothing is trusted.

export interface JoinOptions {
  token?: unknown; // Legion.SDK.auth.getToken(): the only way to be signed in
  name?: unknown; // guest display name (Bloxity guest identity, "Comet42")
  pfp?: unknown; // guest profile picture
  title?: unknown;
  avatar?: unknown;
  pose?: unknown;
  hat?: unknown; // cosmetic hat id
  outfit?: unknown; // worn class outfit (class id, "" = none)
  ticket?: unknown; // kitchen only: the seat the lobby handed this team member
}

const OUTFITS = new Set([...CLASS_ODDS.map(([id]) => id), ...EXCLUSIVE_CLASSES]);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const pfpOf = (v: unknown) => (typeof v === "string" && v.length <= PFP_MAX_LEN && /^https?:\/\//i.test(v) ? v : "");

export function makePlayer(options?: JoinOptions): PlayerState {
  const p = new PlayerState();
  p.name = str(options?.name, NAME_MAX) || "Guest";
  p.pfp = pfpOf(options?.pfp);
  p.title = str(options?.title, TITLE_MAX);
  applyAvatar(p, options?.avatar);
  applyPose(p, options?.pose);
  applyHat(p, options?.hat);
  applyOutfit(p, options?.outfit);
  return p;
}

// `hat` { hat }: a short id slug ("" = none). Purely cosmetic.
export function applyHat(p: PlayerState, h: unknown) {
  if (typeof h === "string" && h.length <= 16 && ID_PATTERN.test(h)) p.hat = h;
}

// `outfit` { outfit }: the worn class outfit, a known class id or "" (none). Purely cosmetic.
export function applyOutfit(p: PlayerState, o: unknown) {
  if (o === "" || (typeof o === "string" && OUTFITS.has(o))) p.outfit = o;
}

// One class roll from CLASS_ODDS (constants.ts). `rand` is injectable for tests.
export function rollClass(rand: () => number = Math.random): string {
  let r = Math.floor(rand() * 10000);
  for (const [id, w] of CLASS_ODDS) {
    if (r < w) return id;
    r -= w;
  }
  return CLASS_ODDS[0][0];
}

// `isCurrent()` says whether `p` is still this session's player once the API has answered.
export async function identify(p: PlayerState, opts: JoinOptions, isCurrent: () => boolean) {
  const user = await verifyToken(opts?.token);
  if (!isCurrent()) return;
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

export function applyAvatar(p: PlayerState, a: unknown) {
  if (typeof a === "string" && a.length <= AVATAR_MAX_LEN) p.avatar = a;
}

export function applyTitle(p: PlayerState, t: unknown) {
  p.title = str(t, TITLE_MAX);
}

// `pose` ~10/s: { x, y, z, yaw, speed, vy, grounded, hold }.
export function applyPose(p: PlayerState, msg: unknown) {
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
}
