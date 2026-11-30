import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { TEAM_GOAL_PER_SEAT } from "../src/constants.js";
import { makeTickets } from "../src/rooms/KitchenRoom.js";
import { sanitizeSave } from "../src/save.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Any = any;

describe("team goal, hats, progression save fields", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => {
    colyseus = await testServer();
  });
  beforeEach(async () => await colyseus.cleanup());

  it("a kitchen counts sales toward the team goal (rate-limited) and announces it once", async () => {
    const tickets = makeTickets(2);
    const kitchen: Any = await colyseus.createRoom("kitchen", { size: 2, tickets });
    assert.strictEqual(kitchen.state.goalCount, TEAM_GOAL_PER_SEAT * 2);
    const a = await colyseus.sdk.joinById(kitchen.roomId, { ticket: tickets[0], name: "A" });
    const b = await colyseus.sdk.joinById(kitchen.roomId, { ticket: tickets[1], name: "B" });
    let announced = 0;
    a.onMessage("teamGoal", () => announced++);
    b.onMessage("teamGoal", () => {});
    a.send("sale");
    a.send("sale"); // too soon after the first: ignored
    b.send("sale");
    await sleep(80);
    assert.strictEqual(kitchen.state.goalDone, 2);
    kitchen.state.goalDone = kitchen.state.goalCount - 1;
    await sleep(2100); // past SALE_MIN_MS
    b.send("sale");
    await sleep(80);
    assert.strictEqual(kitchen.state.goalDone, kitchen.state.goalCount);
    assert.strictEqual(announced, 1);
    await a.leave();
    await b.leave();
  });

  it("counts intro skip votes once per member and tells everyone", async () => {
    const tickets = makeTickets(2);
    const kitchen: Any = await colyseus.createRoom("kitchen", { size: 2, tickets });
    const a = await colyseus.sdk.joinById(kitchen.roomId, { ticket: tickets[0], name: "A" });
    const b = await colyseus.sdk.joinById(kitchen.roomId, { ticket: tickets[1], name: "B" });
    const seen: Any[] = [];
    a.onMessage("introSkip", (m) => seen.push(m));
    b.onMessage("introSkip", () => {});
    a.send("skipIntro");
    a.send("skipIntro"); // same member again: still one vote
    await sleep(80);
    assert.deepStrictEqual(seen[seen.length - 1], { votes: 1, total: 2 });
    b.send("skipIntro");
    await sleep(80);
    assert.deepStrictEqual(seen[seen.length - 1], { votes: 2, total: 2 });
    await a.leave();
    await b.leave();
  });

  it("relays a hat id (bounded) in both rooms", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const c = await colyseus.connectTo(lobby, { name: "H", hat: "chef" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).hat, "chef");
    c.send("hat", { hat: "<b>bad</b>" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).hat, "chef");
    c.send("hat", { hat: "crown" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).hat, "crown");
  });

  it("keeps the progression fields of a save, bounded", () => {
    const s = sanitizeSave({
      profile: {
        counts: { sold: 12, perfect: 3, "bad key!": 9 },
        achievements: ["first-sale", "<x>"],
        book: { recipes: ["plain", "toppings"], "Bad Page": ["x"] },
        quests: { week: 2900, base: { sold: 4 }, claimed: ["sell"], bonus: true },
        cosm: { hat: "chef", theme: "neon", box: "<script>" },
        cosmOwned: ["hat:chef", "nope"],
        regulars: { Ava_Bakes: 4 },
        earnRate: 1234.5,
      },
      kitchen: { rating: 9, recipeSel: "mushroom", tut: "buy", dayStats: { sold: 3, stars: 7 } },
    })!;
    assert.deepStrictEqual(s.profile.counts, { sold: 12, perfect: 3 });
    assert.deepStrictEqual(s.profile.achievements, ["first-sale"]);
    assert.deepStrictEqual(s.profile.book, { recipes: ["plain", "toppings"] });
    assert.deepStrictEqual(s.profile.quests, { week: 2900, base: { sold: 4 }, claimed: ["sell"], bonus: true });
    assert.deepStrictEqual(s.profile.cosm, { hat: "chef", theme: "neon", box: "" });
    assert.deepStrictEqual(s.profile.cosmOwned, ["hat:chef"]);
    assert.deepStrictEqual(s.profile.regulars, { Ava_Bakes: 4 });
    assert.strictEqual(s.kitchen.rating, 5);
    assert.strictEqual(s.kitchen.recipeSel, "mushroom");
    assert.strictEqual(s.kitchen.tut, "buy");
    assert.strictEqual(s.kitchen.dayStats.stars, 7);
  });
});
