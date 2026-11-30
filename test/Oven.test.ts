import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { OVEN_LOAD_S, OVEN_OVERBAKE, OVEN_RESERVE_S, OVEN_UNLOAD_S } from "../src/constants.js";
import { stepSlot } from "../src/teams.js";
import { OvenSlot } from "../src/rooms/schema/PizzeriaState.js";
import { testServer } from "./server.js";
import { formTeam } from "./teams.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Any = any;

describe("team seats, prep spots and the shared oven", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => {
    colyseus = await testServer();
  });
  beforeEach(async () => await colyseus.cleanup());

  it("seats each chef in pad order, relays their prep stage, and ends the team when all leave", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(lobby, { name: "A" });
    const b = await colyseus.connectTo(lobby, { name: "B" });
    const c = await colyseus.connectTo(lobby, { name: "C" });
    const [sa] = await formTeam([a, b, c]);
    const team = lobby.state.teams.get(sa.team);
    assert.strictEqual(team.ovens.length, 3);
    assert.strictEqual(lobby.state.players.get(a.sessionId).seat, 0);
    assert.strictEqual(lobby.state.players.get(b.sessionId).seat, 1);
    assert.strictEqual(lobby.state.players.get(c.sessionId).seat, 2);
    b.send("prepStage", { stage: "sauced" });
    b.send("prepStage", { stage: "<script>" }); // unknown: ignored
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(b.sessionId).prep, "sauced");
    for (const x of [a, b, c]) x.send("leaveTeam");
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(b.sessionId).team, "");
    assert.strictEqual(lobby.state.players.get(b.sessionId).prep, "");
    assert.strictEqual(lobby.state.teams.size, 0, "the last one out ends the team");
  });

  it("steps a slot through load, bake, done and burns it when nobody pulls", () => {
    const s = new OvenSlot();
    s.state = "load";
    s.bake = 2;
    stepSlot(s, OVEN_LOAD_S);
    assert.strictEqual(s.state, "bake");
    stepSlot(s, 2);
    assert.strictEqual(s.state, "done");
    assert.strictEqual(stepSlot(s, 100), "burnt");
    assert.strictEqual(s.state, "unload");
    assert.strictEqual(s.burnt, true);
    stepSlot(s, OVEN_UNLOAD_S);
    assert.strictEqual(s.state, "ready");
    assert.strictEqual(s.reserve, OVEN_RESERVE_S);
  });

  it("lets a teammate pull a done pizza, keeps it for its owner, then hands it over", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(lobby, { name: "A" });
    const b = await colyseus.connectTo(lobby, { name: "B" });
    const stranger = await colyseus.connectTo(lobby, { name: "S" });
    const strangerSaw: Any[] = [];
    stranger.onMessage("ovenPulled", (m) => strangerSaw.push(m));
    const [sa] = await formTeam([a, b]);
    const kitchen = { state: lobby.state.teams.get(sa.team) };
    const pulled: Any[] = [];
    const bTaken: Any[] = [];
    const bRefused: Any[] = [];
    a.onMessage("ovenPulled", (m) => pulled.push(m));
    b.onMessage("ovenPulled", () => {});
    a.onMessage("ovenTaken", () => {});
    a.onMessage("ovenRefused", () => {});
    b.onMessage("ovenTaken", (m) => bTaken.push(m));
    b.onMessage("ovenRefused", (m) => bRefused.push(m));

    a.send("ovenLoad", { slot: 0, tag: "p1", golden: true, recipe: "toppings", prepTime: 12, bake: 1 });
    await sleep(60);
    b.send("ovenLoad", { slot: 0, tag: "p2", bake: 1 }); // same slot: refused
    await sleep(80);
    const s = kitchen.state.ovens[0];
    assert.strictEqual(s.state, "load");
    assert.strictEqual(s.owner, a.sessionId);
    assert.strictEqual(s.ownerName, "A");
    assert.deepStrictEqual(bRefused[0], { kind: "load", tag: "p2" });

    // jump to just after the ding, late enough to be over-baked
    s.state = "done";
    s.t = 4;
    b.send("ovenPull", { slot: 0 });
    await sleep(80);
    assert.strictEqual(s.state, "unload");
    assert.strictEqual(s.puller, b.sessionId);
    assert.strictEqual(pulled[0].byName, "B");
    assert.strictEqual(pulled[0].owner, a.sessionId);
    assert.ok(Math.abs(s.bakeScore - OVEN_OVERBAKE) < 1e-6);

    s.state = "ready";
    s.reserve = 10;
    b.send("ovenTake", { slot: 0 }); // still A's
    await sleep(80);
    assert.strictEqual(s.state, "ready");
    assert.strictEqual(bRefused[1].kind, "take");
    s.reserve = 0;
    b.send("ovenTake", { slot: 0 }); // reserve ran out: B may take it
    await sleep(80);
    assert.strictEqual(s.state, "idle");
    assert.strictEqual(bTaken[0].tag, "p1");
    assert.strictEqual(bTaken[0].golden, true);
    assert.strictEqual(bTaken[0].recipe, "toppings");
    assert.strictEqual(bTaken[0].prepTime, 12);
    assert.strictEqual(strangerSaw.length, 0, "other players never get a team's messages");
    stranger.send("ovenPull", { slot: 0 }); // not on a team: ignored
  });
});
