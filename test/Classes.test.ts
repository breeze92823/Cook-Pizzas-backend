import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { CLASS_ODDS } from "../src/constants.js";
import { rollClass } from "../src/players.js";
import { sanitizeSave } from "../src/save.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Any = any;

describe("classes: server spin, outfit relay, save field", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => {
    colyseus = await testServer();
  });
  beforeEach(async () => await colyseus.cleanup());

  it("odds add up to 100% and map the whole range", () => {
    assert.strictEqual(CLASS_ODDS.reduce((a, [, w]) => a + w, 0), 10000);
    assert.strictEqual(rollClass(() => 0), "Deliverer");
    assert.strictEqual(rollClass(() => 0.50451), "Chef");
    assert.strictEqual(rollClass(() => 0.80451), "Pizza Guy");
    assert.strictEqual(rollClass(() => 0.95451), "The Boss");
    assert.strictEqual(rollClass(() => 0.9999), "Master Chef");
  });

  it("the lobby answers classSpin with 1 or 3 known rolls, rate-limited", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const c = await colyseus.connectTo(lobby, { name: "S" });
    const got: Any[] = [];
    c.onMessage("classSpinResult", (m: Any) => got.push(m));
    c.send("classSpin", { id: 7, count: 3 });
    c.send("classSpin", { id: 8, count: 1 }); // too soon: ignored
    await sleep(120);
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].id, 7);
    assert.strictEqual(got[0].rolls.length, 3);
    const ids = CLASS_ODDS.map(([id]) => id);
    for (const r of got[0].rolls) assert.ok(ids.includes(r));
    await sleep(450);
    c.send("classSpin", { id: 9, count: 99 }); // bad count -> 1
    await sleep(120);
    assert.strictEqual(got[1].rolls.length, 1);
  });

  it("relays a known class outfit only", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const c = await colyseus.connectTo(lobby, { name: "O", outfit: "Chef" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).outfit, "Chef");
    c.send("outfit", { outfit: "Hacker" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).outfit, "Chef");
    c.send("outfit", { outfit: "Penguin" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).outfit, "Penguin");
    c.send("outfit", { outfit: "" });
    await sleep(50);
    assert.strictEqual(lobby.state.players.get(c.sessionId).outfit, "");
  });

  it("keeps outfitOn (default on) and the new class ids", () => {
    assert.strictEqual(sanitizeSave({ profile: {} })!.profile.outfitOn, true);
    const s = sanitizeSave({ profile: { outfitOn: false, role: "Master Chef", classes: ["Deliverer", "Gingerbread Man"] } })!;
    assert.strictEqual(s.profile.outfitOn, false);
    assert.strictEqual(s.profile.role, "Master Chef");
    assert.deepStrictEqual(s.profile.classes, ["Deliverer", "Gingerbread Man"]);
  });
});
