import { useEffect, useState, useCallback, useRef } from "react";
import {
  Mic,
  PhoneOff,
  Loader2,
  Radio,
  MessageSquare,
  Clock3,
} from "lucide-react";
import toast from "react-hot-toast";
import { useDeepgramVoiceAgent } from "../../../hooks/useDeepgramVoiceAgent";
import api from "../../../lib/api";
import { useInterview } from "../../../context/InterviewContext";
import { LiquidMetalButton } from "../../ui/liquid-metal-button";
import { EndInterviewModal } from "../../TokenConfirmModal";

/**
 * VoiceInterviewAgent — Real-time voice interview using Deepgram Voice Agent
 *
 * Props:
 *   interviewId       — string
 *   systemPrompt      — string (AI persona instructions)
 *   context           — object (role, jobDescription, subject, topic, etc.)
 *   onTranscriptUpdate — (transcript) => void
 *   onEnd             — () => void
 */

// ── Animated voice waveform ────────────────────────────────────────────────────

const VoiceWaveform = ({ active, color = "#ea580c" }) => (
  <div className="flex items-end gap-[3px] h-10">
    {[0, 1, 2, 3, 4, 5, 6].map((i) => (
      <span
        key={i}
        className="w-1 rounded-full transition-all"
        style={{
          backgroundColor: color,
          animation: active ? `wave 0.9s ease-in-out infinite` : "none",
          animationDelay: active ? `${i * 0.1}s` : "0s",
          height: active ? "100%" : "20%",
        }}
      />
    ))}
    <style>{`
      @keyframes wave {
        0%, 100% { transform: scaleY(0.3); }
        50% { transform: scaleY(1); }
      }
    `}</style>
  </div>
);

// ── Conversation transcript bubble ────────────────────────────────────────────

const TranscriptBubble = ({ role, text, timestamp }) => {
  const isAgent = role === "agent";
  return (
    <div
      className={`flex items-start gap-3 ${isAgent ? "" : "flex-row-reverse"}`}
    >
      <div
        className={`flex-shrink-0 h-8 w-8 rounded-full flex items-center justify-center ${
          isAgent
            ? "bg-[#ea580c]/10 text-[#ea580c]"
            : "bg-blue-500/10 text-blue-600 dark:text-blue-400"
        }`}
      >
        {isAgent ? <Radio size={14} /> : <Mic size={14} />}
      </div>
      <div className="flex-1 max-w-[80%] space-y-1">
        <div
          className={`rounded-2xl px-4 py-3 ${
            isAgent
              ? "bg-gray-100 dark:bg-[#1e1e1e] border border-gray-200 dark:border-[#2a2a2a]"
              : "bg-blue-500/10 dark:bg-blue-500/20 border border-blue-200 dark:border-blue-500/30"
          }`}
        >
          <p
            className={`text-sm leading-relaxed ${
              isAgent
                ? "text-gray-800 dark:text-gray-200"
                : "text-blue-900 dark:text-blue-100"
            }`}
          >
            {text}
          </p>
        </div>
        <p className="text-[10px] text-gray-400 dark:text-gray-500 px-2">
          {timestamp}
        </p>
      </div>
    </div>
  );
};

// ── Main component ─────────────────────────────────────────────────────────────

export default function VoiceInterviewAgent({
  interviewId,
  systemPrompt,
  context,
  startedAt,
  durationMs = 30 * 60 * 1000,
  onTranscriptUpdate,
  onEnd,
}) {
  const { endInterview } = useInterview();
  const [isEnding, setIsEnding] = useState(false);
  const [endModalOpen, setEndModalOpen] = useState(false);
  const [remainingMs, setRemainingMs] = useState(durationMs);
  const autoEndingRef = useRef(false);
  const timeoutHandled = useRef(false);

  const [transcript, setTranscript] = useState(context.restoredTurns || []);
  const transcriptEndRef = useRef(null);
  const transcriptRef = useRef(transcript);
  const spacePressIdRef = useRef(0);

  const normalizeText = useCallback(
    (value) => (value || "").replace(/\s+/g, " ").trim().toLowerCase(),
    [],
  );

  const mergeIncrementalText = useCallback(
    (existingText, incomingText) => {
      const existing = (existingText || "").trim();
      const incoming = (incomingText || "").trim();
      if (!incoming) return existing;
      if (!existing) return incoming;

      const normalizedExisting = normalizeText(existing);
      const normalizedIncoming = normalizeText(incoming);

      if (normalizedExisting === normalizedIncoming) return existing;
      if (normalizedIncoming.startsWith(normalizedExisting)) return incoming;
      if (normalizedExisting.startsWith(normalizedIncoming)) return existing;

      return `${existing} ${incoming}`.trim();
    },
    [normalizeText],
  );

  const handleTranscript = useCallback(
    (text) => {
      const incoming = (text || "").trim();
      if (!incoming) return;

      const timestamp = new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
      const currentTurnId =
        window.speakMode === "normal"
          ? window.speechTurnId
          : spacePressIdRef.current;

      setTranscript((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === "user" && last.pressId === currentTurnId) {
          const mergedText = mergeIncrementalText(last.text, incoming);
          if (normalizeText(mergedText) === normalizeText(last.text)) {
            return prev;
          }
          const updatedList = [...prev];
          updatedList[updatedList.length - 1] = {
            ...last,
            text: mergedText,
            timestamp,
          };
          transcriptRef.current = updatedList;
          onTranscriptUpdate?.(updatedList[updatedList.length - 1]);
          return updatedList;
        }
        const newMsg = {
          role: "user",
          text: incoming,
          timestamp,
          pressId: currentTurnId,
        };
        const updatedList = [...prev, newMsg];
        transcriptRef.current = updatedList;
        onTranscriptUpdate?.(newMsg);
        return updatedList;
      });
    },
    [mergeIncrementalText, normalizeText, onTranscriptUpdate],
  );

  const handleAgentMessage = useCallback(
    (text) => {
      const incoming = (text || "").trim();
      if (!incoming) return;

      const timestamp = new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
      setTranscript((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === "agent") {
          const mergedText = mergeIncrementalText(last.text, incoming);
          if (normalizeText(mergedText) === normalizeText(last.text)) {
            return prev;
          }
          const updatedList = [...prev];
          updatedList[updatedList.length - 1] = {
            ...last,
            text: mergedText,
            timestamp,
          };
          transcriptRef.current = updatedList;
          onTranscriptUpdate?.(updatedList[updatedList.length - 1]);
          return updatedList;
        }
        const newMsg = { role: "agent", text: incoming, timestamp };
        const updatedList = [...prev, newMsg];
        transcriptRef.current = updatedList;
        onTranscriptUpdate?.(newMsg);
        return updatedList;
      });
    },
    [mergeIncrementalText, normalizeText, onTranscriptUpdate],
  );

  const handleError = useCallback((error) => {
    console.error("[Voice Agent Error]", error);
    toast.error(error || "Voice agent error");
  }, []);

  const {
    connect,
    disconnect,
    flushAgentQueues,
    isConnected,
    isLoading,
    isUserSpeaking,
  } = useDeepgramVoiceAgent({
    onTranscript: handleTranscript,
    onAgentMessage: handleAgentMessage,
    onError: handleError,
  });

  const [isHoldingToSpeak, setIsHoldingToSpeak] = useState(false);

  const startHolding = useCallback(() => {
    window.isSpacePressed = true;
    spacePressIdRef.current += 1;
    setIsHoldingToSpeak(true);
  }, []);

  const stopHolding = useCallback(() => {
    window.isSpacePressed = false;
    setIsHoldingToSpeak(false);
    flushAgentQueues();
  }, [flushAgentQueues]);

  const [speakMode, setSpeakMode] = useState(window.speakMode || "hold"); // "hold" or "normal"

  const formatRemaining = useCallback((ms) => {
    const safeMs = Math.max(0, ms);
    const totalSeconds = Math.ceil(safeMs / 1000);
    const mins = Math.floor(totalSeconds / 60)
      .toString()
      .padStart(2, "0");
    const secs = (totalSeconds % 60).toString().padStart(2, "0");
    return `${mins}:${secs}`;
  }, []);

  const computeRemainingMs = useCallback(() => {
    if (!startedAt) return durationMs;
    const started = new Date(startedAt).getTime();
    if (!Number.isFinite(started)) return durationMs;
    return Math.max(0, durationMs - (Date.now() - started));
  }, [durationMs, startedAt]);

  useEffect(() => {
    window.speakMode = speakMode;
  }, [speakMode]);

  // Auto-connect on mount
  useEffect(() => {
    if (computeRemainingMs() > 0) connect({
      systemPrompt,
      context: { ...context, interviewId },
    });

    const handleKeyDown = (e) => {
      if (window.speakMode === "normal") return;
      // Ignore space if typing in an input field (just in case)
      if (
        document.activeElement.tagName === "INPUT" ||
        document.activeElement.tagName === "TEXTAREA"
      )
        return;
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        startHolding();
      }
    };

    const handleKeyUp = (e) => {
      if (window.speakMode === "normal") return;
      if (
        document.activeElement.tagName === "INPUT" ||
        document.activeElement.tagName === "TEXTAREA"
      )
        return;
      if (e.code === "Space") {
        e.preventDefault();
        stopHolding();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    // Cleanup on unmount
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      disconnect();
    };
  }, [
    interviewId,
    computeRemainingMs,
    connect,
    disconnect,
    context,
    systemPrompt,
    startHolding,
    stopHolding,
  ]);

  // Save the last complete snapshot independently of the AI feedback request.
  useEffect(() => {
    if (isEnding || !transcript.length) return;
    const timer = setTimeout(() => {
      const turns = transcript.map(({ role, text }) => ({ role, text }));
      api.post("/interview/checkpoint", { interviewId, revision: Date.now(), turns })
        .catch(() => toast.error("Could not save progress. Keep this tab open.", { id: "checkpoint" }));
    }, 1500);
    return () => clearTimeout(timer);
  }, [interviewId, transcript, isEnding]);

  // Auto-scroll to latest message
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcript]);

  const handleEndInterview = useCallback(
    async ({ autoEnded = false } = {}) => {
      if (isEnding || autoEndingRef.current) return;
      autoEndingRef.current = true;
      setIsEnding(true);
      setEndModalOpen(false);
      disconnect();

      try {
        const conversationTurns = transcriptRef.current
          .filter((m) => m?.text?.trim())
          .map((m) => ({ role: m.role, text: m.text.trim() }));

        const data = await endInterview(interviewId, {
          conversationTurns,
        });
        if (autoEnded) {
          toast("30-minute limit reached. Interview ended automatically.");
        } else {
          toast.success("Interview completed. Analysis generated.");
        }
        onEnd?.(data.feedback, data.score);
      } catch (error) {
        toast.error(error.response?.data?.message || "Feedback unavailable. Select End Interview to retry for free.");
      } finally {
        autoEndingRef.current = false;
        setIsEnding(false);
      }
    },
    [disconnect, endInterview, interviewId, onEnd, isEnding],
  );

  useEffect(() => {
    setRemainingMs(computeRemainingMs());
    const interval = setInterval(() => {
      setRemainingMs(computeRemainingMs());
    }, 1000);
    return () => clearInterval(interval);
  }, [computeRemainingMs]);

  useEffect(() => {
    if (remainingMs > 0 || timeoutHandled.current) return;
    if (isEnding) return;
    timeoutHandled.current = true;
    handleEndInterview({ autoEnded: true });
  }, [remainingMs, isEnding, handleEndInterview]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex-shrink-0 mb-2 pb-4 border-b border-gray-200 dark:border-[#2a2a2a] space-y-3">
        {/* Row 1: title + status (always visible) */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-[#ea580c]/10 flex items-center justify-center flex-shrink-0">
              <Radio size={18} className="text-[#ea580c]" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white truncate">
                Live Voice Interview
              </h2>
              <p className="text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5 mt-0.5">
                {isConnected ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-green-500 animate-pulse flex-shrink-0" />
                    Connected &bull;{" "}
                    {speakMode === "hold"
                      ? "Hold Space to Speak"
                      : "Speak Normally"}
                  </>
                ) : isLoading ? (
                  <>
                    <Loader2 size={10} className="animate-spin flex-shrink-0" />
                    Connecting...
                  </>
                ) : (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-gray-400 flex-shrink-0" />
                    Disconnected
                  </>
                )}
              </p>
            </div>
          </div>

          {/* Timer — always visible top-right */}
          <span className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-gray-100 dark:bg-[#1a1a1a] text-xs font-semibold text-gray-700 dark:text-gray-300 flex-shrink-0">
            <Clock3 size={12} />
            {formatRemaining(remainingMs)}
          </span>
        </div>

        {/* Row 2: speak mode toggle + end button (wraps on mobile) */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Speak Mode Toggle */}
          <div className="flex items-center bg-gray-100 dark:bg-[#1a1a1a] rounded-xl p-1 flex-1 min-w-[160px]">
            <button
              onClick={() => setSpeakMode("hold")}
              className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                speakMode === "hold"
                  ? "bg-white dark:bg-[#2a2a2a] text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
              }`}
            >
              Hold
            </button>
            <button
              onClick={() => setSpeakMode("normal")}
              className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                speakMode === "normal"
                  ? "bg-white dark:bg-[#2a2a2a] text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
              }`}
            >
              Normal
            </button>
          </div>

          {/* End interview button */}
          <button
            onClick={() => setEndModalOpen(true)}
            disabled={isEnding}
            className="flex items-center justify-center gap-2 h-9 px-4 rounded-xl bg-red-500 text-white text-xs font-semibold hover:bg-red-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0 sm:w-auto w-full"
          >
            {isEnding ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <PhoneOff size={13} />
            )}
            {isEnding ? "Ending..." : "End Interview"}
          </button>
        </div>
      </div>

      {/* Conversation transcript */}
      <div className="flex-1 overflow-y-auto px-1 min-h-0 pt-2">
        {transcript.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <div className="h-16 w-16 rounded-2xl bg-gray-100 dark:bg-[#1e1e1e] flex items-center justify-center mb-4">
              <MessageSquare size={24} className="text-gray-400" />
            </div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-1">
              Conversation Started
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 max-w-md">
              The AI interviewer will begin asking questions. Speak naturally
              and the conversation will flow automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4 pb-4">
            {transcript.map((msg, idx) => (
              <TranscriptBubble
                key={idx}
                role={msg.role}
                text={msg.text}
                timestamp={msg.timestamp}
              />
            ))}
            <div ref={transcriptEndRef} />
          </div>
        )}
      </div>

      {/* Tips footer and Hold to speak button */}
      <div className="flex-shrink-0 mt-4 pt-4 border-t border-gray-200 dark:border-[#2a2a2a] flex flex-col items-center justify-center pb-2">
        {speakMode === "hold" ? (
          /* Mobile / Desktop Hold to Speak Button */
          <div
            onMouseDown={startHolding}
            onMouseUp={stopHolding}
            onMouseLeave={stopHolding}
            onTouchStart={(e) => {
              e.preventDefault(); // Prevent scrolling/zooming when holding
              startHolding();
            }}
            onTouchEnd={stopHolding}
            onTouchCancel={stopHolding}
            className="cursor-pointer select-none"
          >
            <div
              className={`transition-transform duration-200 ${isHoldingToSpeak ? "scale-95" : "scale-100"}`}
            >
              <LiquidMetalButton
                label={
                  isHoldingToSpeak ? "Listening..." : "Hold Space to Speak"
                }
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <VoiceWaveform active={isUserSpeaking} color="#3b82f6" />
            <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">
              Listening continuously... Speak normally.
            </p>
          </div>
        )}
      </div>
      {/* End interview confirmation modal */}
      <EndInterviewModal
        open={endModalOpen}
        ending={isEnding}
        onCancel={() => setEndModalOpen(false)}
        onConfirm={() => handleEndInterview()}
      />
    </div>
  );
}
