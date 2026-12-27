import { randomBytes } from "node:crypto";
import { Server } from "engine.io";
import WebSocket from "ws";

const endpoint = "wss://agent.deepgram.com/v1/agent/converse";
// The backend runs in one container. Tickets never go in URLs or server logs.
const pending = new Map();
const active = new Map();

export function connectAgent(key) {
  const socket = new WebSocket(endpoint, {
    headers: { Authorization: `Token ${key}` }, handshakeTimeout: 8000, maxPayload: 1024 * 1024,
  });
  return new Promise((resolve, reject) => {
    socket.on("error", () => reject(new Error("Voice agent unavailable.")));
    socket.once("open", () => resolve(socket));
  });
}

export async function reserveAgent({ id, expires }, key, connect = connectAgent) {
  // Verify upstream authorization before the controller saves or charges.
  const agent = await connect(key);
  const ticket = "relay." + randomBytes(32).toString("base64url");
  const timer = setTimeout(() => {
    pending.delete(ticket);
    agent.close();
  }, 25000).unref();
  pending.set(ticket, { agent, id: String(id), expires, timer });
  agent.once("close", () => {
    clearTimeout(timer);
    pending.delete(ticket);
  });
  return ticket;
}

// Only the prompt and greeting can vary. The client cannot select external
// providers, callback URLs, credentials or additional tools through the relay.
export function agentSettings(message) {
  const prompt = message?.agent?.think?.prompt;
  const greeting = message?.agent?.greeting;
  if (message?.type !== "Settings" || typeof prompt !== "string" || prompt.length > 60000 ||
      typeof greeting !== "string" || greeting.length > 2000) return null;
  return {
    type: "Settings",
    audio: {
      input: { encoding: "linear16", sample_rate: 16000 },
      output: { encoding: "linear16", sample_rate: 24000 },
    },
    agent: {
      listen: { provider: { type: "deepgram", model: "flux-general-en", version: "v2" } },
      speak: { provider: { type: "deepgram", model: "flux-hannah-en", version: "v2", speed: 1, expressivity: 2 } },
      think: {
        provider: { type: "deepgram", model: "think-fast", temperature: 0.6, voice_prompt_opt_out: false },
        prompt,
        functions: [{
          name: "get_ai_response",
          description: "Call this function for every user message. Never reply directly.",
          parameters: { type: "object", required: ["user_message"], properties: {
            user_message: { type: "string", description: "The user's exact spoken message" },
          } },
        }],
      },
      greeting,
    },
  };
}

export function closeVoiceRelay(id) {
  active.get(String(id))?.close(true);
  for (const [ticket, entry] of pending) {
    if (entry.id !== String(id)) continue;
    pending.delete(ticket);
    clearTimeout(entry.timer);
    entry.agent.close();
  }
}

function authorize(client, ticket) {
  const entry = pending.get(ticket);
  if (!entry) return client.close(true);
  pending.delete(ticket);
  const { agent, id, expires, timer } = entry;
  clearTimeout(timer);
  if (agent.readyState !== WebSocket.OPEN || Date.now() >= expires) {
    agent.close();
    return client.close(true);
  }

  active.get(id)?.close(true);
  active.set(id, client);
  const end = setTimeout(() => client.close(true), expires - Date.now()).unref();
  client.once("close", () => {
    if (active.get(id) === client) active.delete(id);
    clearTimeout(end);
    agent.close();
  });
  agent.once("close", () => client.close(true));
  agent.on("message", (data, binary) => {
    if (client.writeBuffer.length > 256) return client.close(true);
    client.send(binary ? data : data.toString());
  });

  let configured = false;
  client.on("message", data => {
    if (agent.readyState !== WebSocket.OPEN || agent.bufferedAmount > 1024 * 1024) return client.close(true);
    if (typeof data !== "string") {
      if (!configured || data.length > 32768) return client.close(true);
      return agent.send(data, { binary: true });
    }
    let message;
    try { message = JSON.parse(data); } catch { return client.close(true); }
    if (!configured) {
      message = agentSettings(message);
      if (!message) return client.close(true);
      configured = true;
    } else if (!["KeepAlive", "FunctionCallResponse", "InjectAgentMessage"].includes(message?.type)) {
      return client.close(true);
    }
    agent.send(JSON.stringify(message));
  });
  client.send("ready");
}

export function attachVoiceRelay(server, origins) {
  const engine = new Server({
    cors: { origin: origins, credentials: true },
    allowRequest: (req, done) => done(null, !req.headers.origin || origins.includes(req.headers.origin)),
    maxHttpBufferSize: 128 * 1024, perMessageDeflate: false, httpCompression: false,
  });
  engine.on("connection", client => {
    const timeout = setTimeout(() => client.close(true), 5000).unref();
    client.once("close", () => clearTimeout(timeout));
    client.once("message", ticket => {
      clearTimeout(timeout);
      authorize(client, ticket);
    });
  });
  engine.attach(server, { path: "/api/interview/voice-stream" });
  return engine;
}
