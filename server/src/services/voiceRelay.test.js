import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
const { Socket } = createRequire(new URL("../../../client/package.json", import.meta.url))("engine.io-client");
import { relaySocket } from "../../../client/src/lib/voiceRelay.js";
import { attachVoiceRelay, closeVoiceRelay, reserveAgent } from "./voiceRelay.js";
import { voiceGrant } from "../controllers/voice.controller.js";

class Agent extends EventEmitter {
  readyState = 1;
  send(data) { this.emit("sent", data); }
  close() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit("close");
  }
}

const session = { id: "sample", expires: Date.now() + 60000 };
const settings = { type: "Settings", agent: {
  greeting: "Hello", think: { prompt: "Mock interview", provider: { type: "external" } },
} };

async function setup(t) {
  const server = createServer();
  const relay = attachVoiceRelay(server, ["http://localhost:5173"]);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    closeVoiceRelay(session.id);
    relay.close();
    server.close();
    server.closeAllConnections();
  });
  return "http://127.0.0.1:" + server.address().port;
}

test("a forbidden grant uses a single-use ticket and the same browser audio interface", { timeout: 8000 }, async t => {
  const url = await setup(t);
  const agent = new Agent();
  process.env.DEEPGRAM_API_KEY = "fixture-secret";
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  await assert.rejects(voiceGrant());
  await assert.rejects(voiceGrant(session, async () => { throw Error("unavailable"); }));
  const ticket = await voiceGrant(session, async () => agent);
  assert.ok(ticket.startsWith("relay.") && !ticket.includes(process.env.DEEPGRAM_API_KEY));
  t.mock.restoreAll();
  const client = relaySocket(url, ticket);
  await new Promise((resolve, reject) => { client.onopen = resolve; client.onerror = reject; });
  const sent = once(agent, "sent");
  client.send(JSON.stringify(settings));
  const config = JSON.parse((await sent)[0]);
  assert.equal(config.agent.think.provider.type, "deepgram");
  assert.equal(config.agent.think.prompt, "Mock interview");
  const audio = once(agent, "sent");
  client.send(new Uint8Array([1, 2, 3]).buffer);
  assert.deepEqual([...(await audio)[0]], [1, 2, 3]);
  const reply = new Promise(resolve => { client.onmessage = event => resolve(event.data); });
  agent.emit("message", Buffer.from([4, 5]), true);
  assert.deepEqual([...new Uint8Array(await (await reply).arrayBuffer())], [4, 5]);
  const replay = relaySocket(url, ticket);
  await new Promise(resolve => { replay.onclose = resolve; });
  assert.equal(agent.readyState, 1);
  const closed = new Promise(resolve => { client.onclose = resolve; });
  closeVoiceRelay(session.id);
  await closed;
  assert.equal(agent.readyState, 3);
});

test("HTTP-only voice rejects expired sessions and stops duplicate settings", { timeout: 8000 }, async t => {
  const origin = await setup(t);
  for (const expired of [true, false]) {
    const agent = new Agent();
    const ticket = await reserveAgent(expired ? { ...session, expires: 1 } : session, "fixture", async () => agent);
    const client = new Socket(origin, { path: "/api/interview/voice-stream", transports: ["polling"] });
    client.on("open", () => client.send(ticket));
    let ready = false;
    client.on("message", msg => {
      ready = msg === "ready";
      client.send(JSON.stringify(settings));
      client.send(JSON.stringify(settings));
    });
    // A rejected polling transport may return HTTP 400 on its final poll.
    await new Promise(resolve => client.once("close", resolve));
    assert.equal(ready, !expired);
    assert.equal(agent.readyState, 3);
  }
});
