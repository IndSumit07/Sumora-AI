import { reserveAgent } from "../services/voiceRelay.js";
import mongoose from "mongoose";
import LiveInterview from "../models/liveInterview.model.js";
import CodingInterview from "../models/codingInterview.model.js";
import { CONFIG } from "../configs/app.config.js";

export async function voiceGrant(session, connect) {
  const key = process.env.DEEPGRAM_API_KEY?.trim();
  if (!key) throw new Error("Voice service unavailable.");
  const response = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST", headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" }, body: "{}",
    signal: AbortSignal.timeout(8000),
  });
  // Usage-only keys can open an agent but cannot mint browser JWTs.
  if (response.status === 403 && session) return reserveAgent(session, key, connect);
  if (!response.ok) throw new Error("Voice service unavailable.");
  const data = await response.json();
  if (!data.access_token) throw new Error("Voice service unavailable.");
  return data.access_token;
}

export async function getVoiceToken(req, res) {
  const { interviewId, mode } = req.body;
  if (!mongoose.isObjectIdOrHexString(interviewId)) return res.sendStatus(400);
  const coding = mode === "coding";
  const Model = coding ? CodingInterview : LiveInterview;
  const duration = coding ? CONFIG.interview.CODING_DURATION_MS : CONFIG.interview.DURATION_MS;
  const active = await Model.findOne({
    _id: interviewId, user: req.user.id, status: "active",
    createdAt: { $gt: new Date(Date.now() - duration) },
  }).select("createdAt").lean();
  if (!active) return res.status(404).json({ message: "Active session not found." });
  try {
    res.set("Cache-Control", "no-store").json({ token: await voiceGrant(req.body.relay === true ? {
      id: interviewId, expires: active.createdAt.getTime() + duration,
    } : null) });
  } catch {
    res.status(503).json({ message: "Voice service unavailable. Please reconnect." });
  }
}

export async function speak(req, res) {
  const { text } = req.body;
  if (typeof text !== "string" || !text.trim() || text.length > 2000) return res.sendStatus(400);
  if (!process.env.DEEPGRAM_API_KEY) return res.sendStatus(503);
  const result = await fetch("https://api.deepgram.com/v1/speak?model=aura-2-ophelia-en", {
    method: "POST", body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, "Content-Type": "application/json" },
  });
  if (!result.ok) return res.sendStatus(502);
  res.set("Cache-Control", "no-store").type("audio/mpeg").send(Buffer.from(await result.arrayBuffer()));
}
