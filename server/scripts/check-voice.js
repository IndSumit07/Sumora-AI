// Deployment diagnostic. No microphone, API keys, grants or account data are logged.
import { voiceGrant } from "../src/controllers/voice.controller.js";
import { closeVoiceRelay } from "../src/services/voiceRelay.js";

const id = "deployment-check";
try {
  if (!process.env.DEEPGRAM_API_KEY?.trim()) {
    console.warn("Voice check: missing server configuration");
  } else {
    const token = await voiceGrant({ id, expires: Date.now() + 10000 });
    console.log(token.startsWith("relay.") ? "Voice check: relay authorized" : "Voice check: grant authorized");
  }
} catch {
  console.warn("Voice check: provider unavailable");
} finally {
  closeVoiceRelay(id);
}
