import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { setVerifierForTest } from "../src/auth.js";
import { PAD_QUEUE_SECONDS, ROOM_MAX_CLIENTS } from "../src/constants.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("pizzeria room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => {
    colyseus = await testServer();
    // Fake Bloxity API: "tok-<id>" is valid for account <id>.
    setVerifierForTest(async (token) =>
      token.startsWith("tok-") ? { id: token.slice(4), username: token.slice(4), displayName: `User ${token.slice(4)}`, pfp: "https://static.bloxity.io/img/pfps/1.png", outfitKey: "o1" } : null,
    );
  });
  after(() => setVerifierForTest(null));
  beforeEach(async () => await colyseus.cleanup());

  it("holds at most 4 players", async () => {
    assert.strictEqual(ROOM_MAX_CLIENTS, 4);
    const room = await colyseus.createRoom("pizzeria", {});
    for (let i = 0; i < 4; i++) await colyseus.connectTo(room, { name: `P${i}` });
    await assert.rejects(colyseus.connectTo(room, { name: "P5" }));
  });

  it("verifies identity on the server and never trusts a client id", async () => {
    const room = await colyseus.createRoom("pizzeria", {});
    const a = await colyseus.connectTo(room, { token: "tok-acc1", name: "Spoof" });
    const b = await colyseus.connectTo(room, { token: "bad-token-xx", name: "Comet42", userId: "acc1" } as any);
    await sleep(50);
    const pa = room.state.players.get(a.sessionId)!;
    const pb = room.state.players.get(b.sessionId)!;
    assert.strictEqual(pa.userId, "acc1");
    assert.strictEqual(pa.signedIn, true);
    assert.strictEqual(pa.name, "User acc1");
    assert.strictEqual(pb.userId, "");
    assert.strictEqual(pb.signedIn, false);
    assert.strictEqual(pb.name, "Comet42");
  });

  it("relays poses and looks, bounded", async () => {
    const room = await colyseus.createRoom("pizzeria", {});
    const a = await colyseus.connectTo(room, { name: "A", avatar: '{"equipped":{}}' });
    a.send("pose", { x: 1e9, y: 2, z: -3, yaw: 7, speed: 5, vy: -1, grounded: false, zone: "kitchen", hold: "pizza" });
    await sleep(50);
    const p = room.state.players.get(a.sessionId)!;
    assert.strictEqual(p.x, 2000);
    assert.strictEqual(p.zone, "kitchen");
    assert.strictEqual(p.hold, "pizza");
    assert.ok(Math.abs(p.yaw - Math.atan2(Math.sin(7), Math.cos(7))) < 1e-5);
    assert.strictEqual(p.avatar, '{"equipped":{}}');
    a.send("pose", { zone: "mars", hold: "<script>" });
    a.send("avatar", { avatar: "x".repeat(5000) });
    await sleep(50);
    assert.strictEqual(p.zone, "kitchen");
    assert.strictEqual(p.hold, "pizza");
    assert.strictEqual(p.avatar, '{"equipped":{}}');
  });

  it("runs a team pad: owner picks a size, others join, the full team starts", async () => {
    const room = await colyseus.createRoom("pizzeria", {});
    const a = await colyseus.connectTo(room, { name: "A" });
    const b = await colyseus.connectTo(room, { name: "B" });
    const starts: any[] = [];
    a.onMessage("start", (m) => starts.push(["a", m]));
    b.onMessage("start", (m) => starts.push(["b", m]));
    const refused: any[] = [];
    b.onMessage("padRefused", (m) => refused.push(m));

    a.send("padEnter", { pad: 1 });
    await sleep(50);
    const pad = room.state.pads[1];
    assert.strictEqual(pad.phase, "picking");
    assert.strictEqual(pad.owner, a.sessionId);
    b.send("padEnter", { pad: 1 });
    await sleep(50);
    assert.deepStrictEqual(refused[0], { pad: 1, reason: "busy" }, "nobody joins while the owner picks");

    b.send("padSize", { size: 2 }); // not the owner: ignored
    a.send("padSize", { size: 2 });
    await sleep(50);
    assert.strictEqual(pad.phase, "queue");
    assert.strictEqual(pad.size, 2);
    assert.strictEqual(pad.seconds, PAD_QUEUE_SECONDS);

    b.send("padEnter", { pad: 1 });
    await sleep(50);
    assert.strictEqual(pad.phase, "starting");
    assert.strictEqual(starts.length, 2);
    assert.strictEqual(starts[0][1].team, starts[1][1].team);
    assert.deepStrictEqual(starts[0][1].members, [a.sessionId, b.sessionId]);
  });

  it("solo size 1 starts at once; friends-only keeps strangers out; the owner leaving hands the pad on", async () => {
    const room = await colyseus.createRoom("pizzeria", {});
    const a = await colyseus.connectTo(room, { token: "tok-a" });
    const b = await colyseus.connectTo(room, { token: "tok-b" });
    const c = await colyseus.connectTo(room, { token: "tok-c" });
    await sleep(50);
    let aStarted = 0;
    a.onMessage("start", () => aStarted++);
    const refusedC: any[] = [];
    c.onMessage("padRefused", (m) => refusedC.push(m));

    a.send("padEnter", { pad: 0 });
    await sleep(30);
    a.send("padSize", { size: 1 });
    await sleep(50);
    assert.strictEqual(aStarted, 1);
    assert.strictEqual(room.state.pads[0].phase, "starting");

    b.send("padEnter", { pad: 2 });
    await sleep(30);
    b.send("padSize", { size: 3 });
    b.send("padFriends", { on: true, friends: ["a"] });
    await sleep(50);
    c.send("padEnter", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(refusedC[0], { pad: 2, reason: "friends" });
    const pad = room.state.pads[2];
    assert.strictEqual(pad.members.length, 1);

    b.send("padLeave");
    await sleep(50);
    assert.strictEqual(pad.phase, "idle");
    assert.strictEqual(room.state.players.get(b.sessionId)!.pad, -1);
  });

  it("a member walking into the kitchen leaves the pad", async () => {
    const room = await colyseus.createRoom("pizzeria", {});
    const a = await colyseus.connectTo(room, { name: "A" });
    a.send("padEnter", { pad: 0 });
    await sleep(30);
    a.send("pose", { zone: "kitchen" });
    await sleep(50);
    assert.strictEqual(room.state.pads[0].phase, "idle");
  });
});
