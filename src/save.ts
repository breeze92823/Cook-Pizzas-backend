// Bounds a client save before it is stored or sent back. The save is the client's whole progress
// (src/progress.js): { profile, kitchen }. The game is client-authoritative, so this only keeps the
// document small and well-formed: numbers finite and clamped, ids short slugs, unknown keys dropped.
// Every key of the client's profileDefaults() / kitchenDefaults() must be listed here, or it is lost
// on reload.

const ID = /^[A-Za-z0-9 _'.-]{1,32}$/;
export const SAVE_LIMITS = { cash: 1e13, wins: 1e12, count: 1e9, day: 1e6, ids: 64, rebirths: 10000 };

const num = (v: unknown, max: number, min = 0): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min);
const int = (v: unknown, max: number, min = 0): number => Math.floor(num(v, max, min));
const bool = (v: unknown): boolean => v === true;
const ids = (v: unknown, re: RegExp = ID): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && re.test(x)))].slice(0, SAVE_LIMITS.ids) : []);
const str = (v: unknown, max: number, re?: RegExp): string => (typeof v === "string" && v.length <= max && (!re || re.test(v)) ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ms timestamps (chest, boost) may be at most a year ahead of the server clock
const stamp = (v: unknown, now: number) => int(v, now + 365 * 24 * 3600 * 1000);

export function sanitizeProfile(raw: unknown, now = Date.now()) {
  const p = obj(raw);
  const streak = obj(p.streak);
  const stats = obj(p.stats);
  return {
    v: 1,
    wins: int(p.wins, SAVE_LIMITS.wins),
    winsFrac: num(p.winsFrac, 1),
    owned: ids(p.owned),
    role: str(p.role, 32, ID) || "Deliverer",
    classes: ids(p.classes),
    title: str(p.title, 32, /^[A-Za-z0-9 '-]{0,32}$/),
    titles: ids(p.titles),
    streak: { day: int(streak.day, 7), last: str(streak.last, 10, /^\d{4}-\d{2}-\d{2}$/) },
    chestAt: stamp(p.chestAt, now),
    boostUntil: stamp(p.boostUntil, now),
    rebirths: int(p.rebirths, SAVE_LIMITS.rebirths),
    stats: { sold: int(stats.sold, SAVE_LIMITS.count), earned: int(stats.earned, SAVE_LIMITS.cash), bestNight: int(stats.bestNight, SAVE_LIMITS.day) },
    counts: counters(p.counts),
    achievements: ids(p.achievements),
    book: bookOf(p.book),
    bookClaimed: ids(p.bookClaimed),
    quests: questsOf(p.quests),
    cosm: { hat: str(obj(p.cosm).hat, 16, SLUG), theme: str(obj(p.cosm).theme, 16, SLUG), box: str(obj(p.cosm).box, 16, SLUG) },
    cosmOwned: ids(p.cosmOwned, /^[a-z]{1,8}:[A-Za-z0-9_-]{1,16}$/),
    regulars: counters(p.regulars, 40, /^[A-Za-z0-9_ ]{1,24}$/),
    streakBest: int(p.streakBest, 7),
    lastSeen: stamp(p.lastSeen, now),
    earnRate: num(p.earnRate, SAVE_LIMITS.cash),
    outfitOn: p.outfitOn !== false, // wear the class outfit (default on)
  };
}

const SLUG = /^[A-Za-z0-9_-]{0,16}$/;
// { key: count } with short keys, at most `max` entries
function counters(v: unknown, max = 32, re = /^[A-Za-z]{1,24}$/): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(obj(v)).slice(0, max)) if (re.test(k)) out[k] = int(n, SAVE_LIMITS.count);
  return out;
}
function bookOf(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(obj(v)).slice(0, 8)) if (/^[a-z]{1,16}$/.test(k)) out[k] = ids(list).slice(0, 16);
  return out;
}
function questsOf(v: unknown) {
  const q = obj(v);
  return { week: int(q.week, 1e6, -1), base: counters(q.base), claimed: ids(q.claimed).slice(0, 12), bonus: bool(q.bonus) };
}

export function sanitizeKitchen(raw: unknown) {
  const k = obj(raw);
  return {
    cash: int(k.cash, SAVE_LIMITS.cash),
    owned: ids(k.owned),
    day: int(k.day, SAVE_LIMITS.day, 1),
    minutes: num(k.minutes, 26 * 60, 0), // the kitchen day runs to 2 AM (client KITCHEN.clock.end)
    dough: int(k.dough, SAVE_LIMITS.count),
    bag: int(k.bag, 100),
    bagGold: int(k.bagGold, 100),
    sold: int(k.sold, SAVE_LIMITS.count),
    today: int(k.today, SAVE_LIMITS.count),
    todayEarn: int(k.todayEarn, SAVE_LIMITS.cash),
    todayStreak: int(k.todayStreak, SAVE_LIMITS.count),
    todayCatch: int(k.todayCatch, SAVE_LIMITS.count),
    goalClaimed: bool(k.goalClaimed),
    conveyor: bool(k.conveyor),
    gun: bool(k.gun),
    anomalyTut: bool(k.anomalyTut),
    revives: int(k.revives, 100000),
    revivePass: bool(k.revivePass),
    bossFreed: bool(k.bossFreed),
    rating: num(k.rating, 5, 1) || 3,
    recipeSel: str(k.recipeSel, 16, SLUG),
    tut: str(k.tut, 8, /^(|buy|done)$/),
    dayStats: (() => {
      const d = obj(k.dayStats);
      return { sold: int(d.sold, SAVE_LIMITS.count), earned: int(d.earned, SAVE_LIMITS.cash), wins: int(d.wins, SAVE_LIMITS.wins), stars: int(d.stars, SAVE_LIMITS.count), best: int(d.best, SAVE_LIMITS.count), perfect: int(d.perfect, SAVE_LIMITS.count) };
    })(),
  };
}

export type Save = { profile: ReturnType<typeof sanitizeProfile>; kitchen: ReturnType<typeof sanitizeKitchen> };

// Null when there is nothing usable (not an object, or neither part present).
export function sanitizeSave(raw: unknown, now = Date.now()): Save | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!r.profile && !r.kitchen) return null;
  return { profile: sanitizeProfile(r.profile, now), kitchen: sanitizeKitchen(r.kitchen) };
}
