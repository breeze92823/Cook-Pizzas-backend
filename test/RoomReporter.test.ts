import assert from "assert";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { installRoomReporter, stopRoomReporter } from "../src/roomReporter.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Open Rooms reporter", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  let fake: http.Server;
  const posts: { url: string; auth: string; body: any }[] = [];
  const env = { ...process.env };

  before(async () => {
    colyseus = await testServer();
    // A stand-in for the Bloxity matchmaker's report endpoint.
    fake = http.createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        posts.push({ url: req.url || "", auth: String(req.headers.authorization || ""), body: JSON.parse(data || "{}") });
        res.end("{}");
      });
    });
    await new Promise<void>((r) => fake.listen(0, r));
  });
  after(() => {
    stopRoomReporter();
    fake.close();
    process.env = env;
  });
  beforeEach(async () => await colyseus.cleanup());

  it("posts this pod's rooms to {MATCHMAKER_REPORT_URL}/{gameId}/rooms with the report token", async () => {
    const lobby = await colyseus.createRoom("lobby", {});
    await colyseus.connectTo(lobby, { name: "A" });
    await colyseus.connectTo(lobby, { name: "B" });

    process.env.MATCHMAKER_REPORT_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1/report/`;
    process.env.BLOXITY_REPORT_TOKEN = "secret";
    process.env.BLOXITY_GAME_ID = "cook-pizzas";
    process.env.POD_NAME = "pod-1";
    installRoomReporter();
    await sleep(300);

    const last = posts.at(-1)!;
    assert.ok(last, "reported at once");
    assert.strictEqual(last.url, "/v1/report/cook-pizzas/rooms");
    assert.strictEqual(last.auth, "Bearer secret");
    assert.strictEqual(last.body.podName, "pod-1");
    const row = last.body.rooms.find((r: any) => r.colyseusRoomId === lobby.roomId);
    assert.deepStrictEqual(
      { name: row.name, clients: row.clients, maxClients: row.maxClients, private: row.private },
      { name: "lobby", clients: 2, maxClients: 20, private: false },
    );
    assert.strictEqual(last.body.players, 2);
  });
});
