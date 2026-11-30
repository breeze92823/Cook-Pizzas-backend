import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { setVerifierForTest } from "../src/auth.js";
import { LOBBY_MAX_CLIENTS, PAD_QUEUE_SECONDS } from "../src/constants.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Lobby test rooms are typed loosely: the state classes come from schema().
type Any = any;

describe("lobby room + pad teams", () => {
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

  it("the lobby holds LOBBY_MAX_CLIENTS players", async () => {
    const room = await colyseus.createRoom("lobby", {});
    for (let i = 0; i < LOBBY_MAX_CLIENTS; i++) await colyseus.connectTo(room, { name: `P${i}` });
    await assert.rejects(colyseus.connectTo(room, { name: "one too many" }));
  });

  it("verifies identity on the server and never trusts a client id", async () => {
    const room: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(room, { token: "tok-acc1", name: "Spoof" });
    const b = await colyseus.connectTo(room, { token: "bad-token-xx", name: "Comet42", userId: "acc1" });
    await sleep(50);
    const pa = room.state.players.get(a.sessionId);
    const pb = room.state.players.get(b.sessionId);
    assert.strictEqual(pa.userId, "acc1");
    assert.strictEqual(pa.name, "User acc1");
    assert.strictEqual(pb.userId, "");
    assert.strictEqual(pb.name, "Comet42");
  });

  it("relays poses and looks, bounded", async () => {
    const room: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(room, { name: "A", avatar: '{"equipped":{}}' });
    a.send("pose", { x: 1e9, y: 2, z: -3, yaw: 7, speed: 5, hold: "item" });
    await sleep(50);
    const p = room.state.players.get(a.sessionId);
    assert.strictEqual(p.x, 2000);
    assert.strictEqual(p.hold, "item");
    assert.strictEqual(p.avatar, '{"equipped":{}}');
    a.send("pose", { hold: "<script>" });
    a.send("avatar", { avatar: "x".repeat(5000) });
    await sleep(50);
    assert.strictEqual(p.hold, "item");
    assert.strictEqual(p.avatar, '{"equipped":{}}');
  });

  it("a full pad team becomes one team in the lobby room; strangers stay out of it", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(lobby, { name: "A" });
    const b = await colyseus.connectTo(lobby, { name: "B" });
    const c = await colyseus.connectTo(lobby, { name: "C" });
    const starts: Record<string, Any> = {};
    a.onMessage("start", (m) => (starts.a = m));
    b.onMessage("start", (m) => (starts.b = m));
    c.onMessage("start", (m) => (starts.c = m));
    const refused: Any[] = [];
    b.onMessage("padRefused", (m) => refused.push(m));

    a.send("padEnter", { pad: 1 });
    await sleep(50);
    const pad = lobby.state.pads[1];
    assert.strictEqual(pad.phase, "picking");
    b.send("padEnter", { pad: 1 });
    await sleep(50);
    assert.deepStrictEqual(refused[0], { pad: 1, reason: "busy" }, "nobody joins while the host picks");

    b.send("padSize", { size: 2 }); // not the owner: ignored
    a.send("padSize", { size: 2 });
    await sleep(50);
    assert.strictEqual(pad.phase, "queue");
    assert.strictEqual(pad.seconds, PAD_QUEUE_SECONDS);

    b.send("padEnter", { pad: 1 });
    await sleep(150);
    assert.strictEqual(pad.phase, "starting");
    assert.ok(starts.a && starts.b && !starts.c);
    assert.strictEqual(starts.a.team, starts.b.team, "one team");
    assert.strictEqual(starts.a.size, 2);
    const pa = lobby.state.players.get(a.sessionId);
    const pb = lobby.state.players.get(b.sessionId);
    const pc = lobby.state.players.get(c.sessionId);
    assert.strictEqual(pa.team, starts.a.team);
    assert.strictEqual(pb.team, starts.a.team);
    assert.strictEqual(pc.team, "", "the stranger stays on the street");
    assert.strictEqual(lobby.state.teams.get(starts.a.team).size, 2);
    assert.strictEqual(lobby.clients.length, 3, "nobody changes room");

    // A chef in a kitchen can't take a pad or start a solo run until back on the street.
    const aRefused: Any[] = [];
    a.onMessage("padRefused", (m) => aRefused.push(m));
    a.send("padEnter", { pad: 0 });
    a.send("solo");
    await sleep(80);
    assert.deepStrictEqual(aRefused[0], { pad: 0, reason: "kitchen" });
    assert.strictEqual(lobby.state.teams.size, 1);

    b.send("pose", { x: 397, z: -2, hold: "carry" });
    await sleep(50);
    assert.strictEqual(pb.hold, "carry");

    // Gone for good: off the team; the last one out ends it.
    await b.leave();
    await sleep(50);
    a.send("leaveTeam");
    await sleep(50);
    assert.strictEqual(pa.team, "");
    assert.strictEqual(lobby.state.teams.size, 0);
  });

  it("solo (size 1 or the PLAY pad) gets a 1-seat kitchen; friends-only keeps strangers out; an empty pad resets", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(lobby, { token: "tok-a" });
    const b = await colyseus.connectTo(lobby, { token: "tok-b" });
    const c = await colyseus.connectTo(lobby, { token: "tok-c" });
    await sleep(50);
    const aStarts: Any[] = [];
    a.onMessage("start", (m) => aStarts.push(m));
    const refusedC: Any[] = [];
    c.onMessage("padRefused", (m) => refusedC.push(m));

    a.send("padEnter", { pad: 0 });
    await sleep(30);
    a.send("padSize", { size: 1 });
    await sleep(150);
    assert.strictEqual(aStarts.length, 1);
    assert.strictEqual(aStarts[0].size, 1);

    a.send("solo"); // already cooking: ignored
    await sleep(80);
    assert.strictEqual(aStarts.length, 1);
    a.send("leaveTeam");
    await sleep(30);
    a.send("solo");
    await sleep(150);
    assert.strictEqual(aStarts.length, 2);
    assert.strictEqual(aStarts[1].pad, -1);
    assert.notStrictEqual(aStarts[1].team, aStarts[0].team);

    b.send("padEnter", { pad: 2 });
    await sleep(30);
    b.send("padSize", { size: 3 });
    b.send("padFriends", { on: true, friends: ["a"] });
    await sleep(50);
    c.send("padEnter", { pad: 2 });
    await sleep(50);
    assert.deepStrictEqual(refusedC[0], { pad: 2, reason: "friends" });

    b.send("padLeave");
    await sleep(50);
    assert.strictEqual(lobby.state.pads[2].phase, "idle");
    assert.strictEqual(lobby.state.players.get(b.sessionId).pad, -1);
  });
});
