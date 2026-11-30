import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { setVerifierForTest } from "../src/auth.js";
import { LOBBY_MAX_CLIENTS, PAD_QUEUE_SECONDS } from "../src/constants.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Lobby test rooms are typed loosely: the state classes come from schema().
type Any = any;

describe("lobby + kitchen rooms", () => {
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

  it("a full pad team gets its own private kitchen sized to the team; strangers are refused", async () => {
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
    assert.notStrictEqual(starts.a.ticket, starts.b.ticket);
    assert.strictEqual(starts.a.host, true, "the first member opens the kitchen");
    assert.strictEqual(starts.b.host, false);
    assert.deepStrictEqual(starts.a.tickets, [starts.a.ticket, starts.b.ticket]);
    assert.strictEqual(starts.b.tickets, undefined, "only the host gets every ticket");

    // The host creates the kitchen (on Bloxity: through a freshly resolved endpoint) and says where.
    const where: Any[] = [];
    b.onMessage("kitchen", (m) => where.push(m));
    const ka = await colyseus.sdk.create("kitchen", { size: starts.a.size, tickets: starts.a.tickets, ticket: starts.a.ticket, private: true, name: "A" });
    b.send("kitchenOpen", { team: starts.a.team, where: ka.roomId }); // not the host: ignored
    a.send("kitchenOpen", { team: starts.a.team, where: "bad where!" }); // malformed: ignored
    await sleep(50);
    assert.strictEqual(where.length, 0);
    a.send("kitchenOpen", { team: starts.a.team, where: `relay-1~${ka.roomId}` });
    await sleep(50);
    assert.deepStrictEqual(where, [{ team: starts.a.team, where: `relay-1~${ka.roomId}` }]);

    const kitchen: Any = colyseus.getRoomById(ka.roomId);
    assert.strictEqual(kitchen.maxClients, 2);
    await assert.rejects(colyseus.sdk.join("kitchen", { ticket: starts.b.ticket }), "private: never matched by join / joinOrCreate");

    await assert.rejects(colyseus.sdk.joinById(ka.roomId, { name: "C" }), "no ticket: refused");
    await assert.rejects(colyseus.sdk.joinById(ka.roomId, { ticket: "made-up" }), "bad ticket: refused");
    await assert.rejects(colyseus.sdk.joinById(ka.roomId, { ticket: starts.a.ticket }), "a ticket seats one player");
    const kb = await colyseus.sdk.joinById(ka.roomId, { ticket: starts.b.ticket, name: "B" });
    await sleep(50);
    assert.strictEqual(kitchen.state.players.size, 2);
    assert.strictEqual(kitchen.state.size, 2);

    kb.send("pose", { x: 397, z: -2, hold: "carry" });
    await sleep(50);
    assert.strictEqual(kitchen.state.players.get(kb.sessionId).hold, "carry");
    await ka.leave();
    await kb.leave();
  });

  it("a host that cannot open the kitchen (or leaves) sends the rest of the team offline", async () => {
    const lobby: Any = await colyseus.createRoom("lobby", {});
    const a = await colyseus.connectTo(lobby, { name: "A" });
    const b = await colyseus.connectTo(lobby, { name: "B" });
    const starts: Record<string, Any> = {};
    a.onMessage("start", (m) => (starts.a = m));
    b.onMessage("start", (m) => (starts.b = m));
    const failed: Any[] = [];
    b.onMessage("startFailed", (m) => failed.push(m));
    b.onMessage("kitchen", () => assert.fail("no kitchen was opened"));
    a.send("padEnter", { pad: 0 });
    await sleep(30);
    a.send("padSize", { size: 2 });
    await sleep(30);
    b.send("padEnter", { pad: 0 });
    await sleep(100);
    b.send("kitchenFailed", { team: starts.a.team }); // not the host: ignored
    await sleep(50);
    assert.strictEqual(failed.length, 0);
    a.send("kitchenFailed", { team: starts.a.team });
    await sleep(50);
    assert.deepStrictEqual(failed, [{ pad: 0 }]);
    a.send("kitchenOpen", { team: starts.a.team, where: "late" }); // too late: the team is closed
    await sleep(50);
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
    assert.strictEqual(aStarts[0].host, true);
    assert.strictEqual(aStarts[0].tickets.length, 1);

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
