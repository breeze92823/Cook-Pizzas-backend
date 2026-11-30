import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";
import type { Collection } from "mongodb";

import type appConfig from "../src/app.config.js";
import { setVerifierForTest } from "../src/auth.js";
import { __setPlayersForTest, type PlayerDoc } from "../src/db.js";
import { __pendingForTest, __resetScoresForTest, legionId } from "../src/leaderboards.js";
import { sanitizeSave } from "../src/save.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// In-memory stand-in for the players collection (findOne + updateOne upsert).
function fakePlayers() {
  const docs = new Map<string, PlayerDoc>();
  const col = {
    async findOne(q: { _id: string }) {
      return docs.get(q._id) ?? null;
    },
    async updateOne(q: { _id: string }, u: { $set: Partial<PlayerDoc>; $setOnInsert?: Partial<PlayerDoc> }) {
      const prev = docs.get(q._id);
      docs.set(q._id, { ...(prev ?? { _id: q._id, ...(u.$setOnInsert ?? {}) }), ...u.$set } as PlayerDoc);
      return { acknowledged: true };
    },
  };
  return { docs, col: col as unknown as Collection<PlayerDoc> };
}

const save = (wins: number, sold = 0) => ({ profile: { wins, stats: { sold, earned: sold * 50, bestNight: 2 }, rebirths: 1, owned: ["hat-chef"], role: "Chef" }, kitchen: { cash: 500, owned: ["press"], day: 3 } });

describe("saves", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let store: ReturnType<typeof fakePlayers>;
  before(async () => {
    colyseus = await testServer();
    setVerifierForTest(async (token) => (token.startsWith("tok-") ? { id: token.slice(4), username: token.slice(4), displayName: token.slice(4), pfp: "", outfitKey: "" } : null));
  });
  after(() => {
    setVerifierForTest(null);
    __setPlayersForTest(null);
  });
  beforeEach(async () => {
    await colyseus.cleanup();
    store = fakePlayers();
    __setPlayersForTest(store.col);
    __resetScoresForTest();
  });

  it("bounds a save: clamps numbers, drops unknown keys and bad ids", () => {
    const s = sanitizeSave({ profile: { wins: -5, owned: ["ok-id", "<script>", 3], hacked: true, streak: { day: 99, last: "nope" } }, kitchen: { cash: Infinity, day: 0, owned: ["oven"] } })!;
    assert.strictEqual(s.profile.wins, 0);
    assert.deepStrictEqual(s.profile.owned, ["ok-id"]);
    assert.strictEqual((s.profile as Record<string, unknown>).hacked, undefined);
    assert.deepStrictEqual(s.profile.streak, { day: 7, last: "" });
    assert.strictEqual(s.kitchen.cash, 0);
    assert.strictEqual(s.kitchen.day, 1);
    assert.strictEqual(sanitizeSave("x"), null);
  });

  it("a new account gets noProgress, then its saves are stored and loaded back", async () => {
    const room = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(room, { token: "tok-user1" });
    let answer = "";
    a.onMessage("noProgress", () => (answer = "none"));
    a.onMessage("progress", () => (answer = "progress"));
    a.send("ready");
    await sleep(80);
    assert.strictEqual(answer, "none");
    a.send("saveProgress", { save: save(1234, 10) });
    await sleep(80);
    assert.strictEqual(store.docs.get("user1")?.save?.profile && (store.docs.get("user1")!.save!.profile as { wins: number }).wins, 1234);
    // leaderboard deltas queued from the accepted save
    const p = __pendingForTest().get(legionId("user1"))!;
    assert.strictEqual(p.sold, 10);
    assert.strictEqual(p.rebirths, 1);

    const b = await colyseus.connectTo(room, { token: "tok-user1" });
    let got: { profile?: { wins?: number } } | null = null;
    b.onMessage("progress", (m: { save: typeof got }) => (got = m.save));
    b.send("ready");
    await sleep(80);
    assert.strictEqual(got!.profile!.wins, 1234);
  });

  it("guests are never saved", async () => {
    const room = await colyseus.createRoom("lobby", {});
    const g = await colyseus.connectTo(room, { name: "Comet" });
    let answer = "";
    g.onMessage("noProgress", () => (answer = "none"));
    g.send("ready");
    await sleep(80);
    assert.strictEqual(answer, "none");
    g.send("saveProgress", { save: save(5) });
    await sleep(80);
    assert.strictEqual(store.docs.size, 0);
  });

  it("a second session on the same account takes over saving", async () => {
    const room = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(room, { token: "tok-user2" });
    let off = false;
    a.onMessage("serverError", () => (off = true));
    a.onMessage("noProgress", () => {});
    a.send("ready");
    await sleep(80);
    const b = await colyseus.connectTo(room, { token: "tok-user2" });
    b.onMessage("noProgress", () => {});
    b.send("ready");
    await sleep(80);
    assert.strictEqual(off, true);
    a.send("saveProgress", { save: save(1) });
    b.send("saveProgress", { save: save(2) });
    await sleep(80);
    assert.strictEqual((store.docs.get("user2")!.save!.profile as { wins: number }).wins, 2);
  });
});
