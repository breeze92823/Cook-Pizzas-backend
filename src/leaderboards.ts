// Bloxity hosted leaderboards, reported by this server from saves it accepted (save.ts), never from
// a raw client packet. Only verified accounts rank ("legion_<id>"); guests are never saved, so never
// reported. Nothing is sent outside a Bloxity deployment (no BLOXITY_REPORT_TOKEN), so local runs
// and tests stay offline.
//
// Boards (the client declares the same list with Legion.SDK.leaderboard.define in its config.js
// LEADERBOARDS: keep the two identical):
//   sold       Pizzas Sold   sum, weekly
//   bestnight  Best Night    best, all time
//   rebirths   Rebirths      best, all time
//   earned     Cash Earned   sum, weekly
import { API_URL, GAME_SLUG } from "./constants.js";
import type { Save } from "./save.js";

export const BOARDS = [
  { id: "sold", label: "Pizzas Sold", order: "desc", mode: "sum", format: "compact", reset: "weekly" },
  { id: "bestnight", label: "Best Night", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "rebirths", label: "Rebirths", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "earned", label: "Cash Earned", order: "desc", mode: "sum", format: "compact", reset: "weekly" },
] as const;

export const LEADERBOARD_EVERY_MS = 15_000;
const BATCH = 200;

const reportToken = () => process.env.BLOXITY_REPORT_TOKEN || "";
const gameId = () => process.env.BLOXITY_GAME_ID || GAME_SLUG;
const apiUrl = () => (process.env.BLOXITY_API_URL || API_URL).replace(/\/$/, "");
export const legionId = (accountId: string) => `legion_${accountId.replace(/#m.*$/, "")}`;

export type Totals = { sold: number; earned: number; bestNight: number; rebirths: number };
export function totalsOf(save: Save | null | undefined): Totals {
  const p = save?.profile;
  return { sold: p?.stats.sold ?? 0, earned: p?.stats.earned ?? 0, bestNight: p?.stats.bestNight ?? 0, rebirths: p?.rebirths ?? 0 };
}

// legion id -> what to send next: sums add up until flushed, bests are the latest value.
const pending = new Map<string, { sold: number; earned: number; bestNight: number | null; rebirths: number | null }>();
const lastBest = new Map<string, { bestNight: number; rebirths: number }>();

// A verified player's save moved from `prev` (loaded / last accepted this session; null = a new
// account) to `next`: queue what they gained.
export function recordProgress(accountId: string, prev: Totals | null, next: Totals): void {
  if (!accountId) return;
  const id = legionId(accountId);
  const p = pending.get(id) ?? { sold: 0, earned: 0, bestNight: null, rebirths: null };
  p.sold += Math.max(0, next.sold - (prev?.sold ?? 0));
  p.earned += Math.max(0, next.earned - (prev?.earned ?? 0));
  const best = lastBest.get(id);
  if (next.bestNight > 0 && next.bestNight !== best?.bestNight) p.bestNight = next.bestNight;
  if (next.rebirths > 0 && next.rebirths !== best?.rebirths) p.rebirths = next.rebirths;
  pending.set(id, p);
}

let fetcher: typeof fetch = (...a) => fetch(...a);

export async function flushLeaderboards(): Promise<void> {
  if (!reportToken() || !pending.size) return;
  const scores: { board: string; userId: string; score: number }[] = [];
  for (const [userId, p] of pending) {
    if (p.sold > 0) scores.push({ board: "sold", userId, score: Math.floor(p.sold) });
    if (p.earned > 0) scores.push({ board: "earned", userId, score: Math.floor(p.earned) });
    if (p.bestNight !== null) scores.push({ board: "bestnight", userId, score: p.bestNight });
    if (p.rebirths !== null) scores.push({ board: "rebirths", userId, score: p.rebirths });
    const b = lastBest.get(userId) ?? { bestNight: 0, rebirths: 0 };
    if (p.bestNight !== null) b.bestNight = p.bestNight;
    if (p.rebirths !== null) b.rebirths = p.rebirths;
    lastBest.set(userId, b);
  }
  pending.clear();
  const url = `${apiUrl()}/v1/leaderboards/hosted/${encodeURIComponent(gameId())}/report`;
  for (let i = 0; i < scores.length; i += BATCH) {
    try {
      const res = await fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${reportToken()}` },
        body: JSON.stringify({ boards: BOARDS, scores: scores.slice(i, i + BATCH) }),
        signal: AbortSignal.timeout(8000),
      });
      console.log("[leaderboards] report", res.status, (await res.text()).slice(0, 300));
    } catch (err) {
      console.warn("[leaderboards] report failed", (err as Error)?.message ?? err);
    }
  }
}

let timer: NodeJS.Timeout | null = null;
export function installScoreReporter(): void {
  if (!reportToken() || timer) return;
  timer = setInterval(() => void flushLeaderboards(), LEADERBOARD_EVERY_MS);
  timer.unref();
  console.log("[leaderboards] reporting every 15s");
}

// Test-only.
export function __pendingForTest() {
  return pending;
}
export function __resetScoresForTest(): void {
  pending.clear();
  lastBest.clear();
}
export function __setFetchForTest(f: typeof fetch | null): void {
  fetcher = f ?? ((...a) => fetch(...a));
}
