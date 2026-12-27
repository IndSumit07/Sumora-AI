import { useState, useRef, useCallback, useEffect } from "react";
import { relaySocket } from "../lib/voiceRelay";
import api, { API_BASE_URL } from "../lib/api";

const DEEPGRAM_AGENT_WS_URL = "wss://agent.deepgram.com/v1/agent/converse";

export function useDeepgramVoiceAgent({
  onTranscript,
  onAgentMessage,
  onError,
  apiEndpoint,
}) {
  const [isConnected, setIsConnected] = useState(false);
  const [isAgentSpeaking, setIsAgentSpeaking] = useState(false);
  const [isUserSpeaking, setIsUserSpeaking] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const wsRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const contextRef = useRef(null);
  const keepAliveIntervalRef = useRef(null);
  const isConnectingRef = useRef(false);
  const retryTimer = useRef(null);
  const activeConnectionIdRef = useRef(0);

  const playbackContextRef = useRef(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef(0);

  // Queue to hold Agent responses while spacebar is held
  const queuedBlobsRef = useRef([]);
  const queuedTextRef = useRef([]);
  const lastConversationTextRef = useRef({
    user: { text: "", ts: 0 },
    agent: { text: "", ts: 0 },
  });

  // Fallback for when Deepgram function calling fails
  const lastUserTranscriptRef = useRef("");
  const accumulatedTranscriptRef = useRef("");
  const functionCallTimeoutRef = useRef(null);
  const functionCallReceivedRef = useRef(false);
  const fallbackTurnIdRef = useRef(0);
  const fallbackFiredRef = useRef(false);

  const normalizeText = useCallback(
    (value) => (value || "").replace(/\s+/g, " ").trim().toLowerCase(),
    [],
  );

  const isDuplicateConversationText = useCallback(
    (role, content) => {
      const key = role === "user" ? "user" : "agent";
      const normalized = normalizeText(content);
      if (!normalized) return true;

      const now = Date.now();
      const previous = lastConversationTextRef.current[key];
      if (previous.text === normalized && now - previous.ts < 4000) {
        return true;
      }

      lastConversationTextRef.current[key] = { text: normalized, ts: now };
      return false;
    },
    [normalizeText],
  );

  // Immediately stop all agent audio playback (used on user interruption)
  const stopPlayback = useCallback(() => {
    if (playbackContextRef.current) {
      try {
        playbackContextRef.current.close().catch(() => {});
      } catch {
        // ignore
      }
      playbackContextRef.current = null;
    }
    nextPlayTimeRef.current = 0;
    activeSourcesRef.current = 0;
    setIsAgentSpeaking(false);
  }, []);

  // Play audio chunks from Deepgram
  const playAudioChunk = useCallback(async (blob) => {
    try {
      const arrayBuffer = await blob.arrayBuffer();
      // Raw 16-bit PCM from Deepgram's "linear16" output format
      const view = new Int16Array(arrayBuffer);

      // Initialize a single context for smooth sequential playback
      if (!playbackContextRef.current) {
        playbackContextRef.current = new (
          window.AudioContext || window.webkitAudioContext
        )({
          sampleRate: 24000,
        });
        nextPlayTimeRef.current = playbackContextRef.current.currentTime;
      }
      const audioCtx = playbackContextRef.current;

      // Fill an AudioBuffer (convert Int16 straight to Float32)
      const audioBuffer = audioCtx.createBuffer(1, view.length, 24000);
      const channelData = audioBuffer.getChannelData(0);
      for (let i = 0; i < view.length; i++) {
        channelData[i] = view[i] / 32768;
      }

      // Schedule for continuous playback
      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioCtx.destination);

      const playTime = Math.max(audioCtx.currentTime, nextPlayTimeRef.current);

      source.onended = () => {
        activeSourcesRef.current = Math.max(0, activeSourcesRef.current - 1);
        if (activeSourcesRef.current === 0) {
          setIsAgentSpeaking(false);
        }
      };

      activeSourcesRef.current += 1;
      setIsAgentSpeaking(true);

      source.start(playTime);
      nextPlayTimeRef.current = playTime + audioBuffer.duration;
    } catch (err) {
      console.error("[Audio Playback] Error:", err);
    }
  }, []);

  // Handle function calls from Deepgram Agent
  const handleFunctionCall = useCallback(
    async (fnData) => {
      const function_call_id = fnData.id || fnData.function_call_id || fnData.functionCallId;
      const functionName = fnData.name || fnData.function_name;

      // Deepgram sends `arguments` as a JSON string; also support pre-parsed objects
      let args = {};
      if (typeof fnData.arguments === "string") {
        try {
          args = JSON.parse(fnData.arguments);
        } catch {
          args = {};
        }
      } else {
        args = fnData.input || fnData.parameters || fnData.arguments || {};
      }


      if (functionName === "get_ai_response") {
        try {
          const endpoint = apiEndpoint || `${API_BASE_URL}/api/interview/voice-agent-response`;
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              userMessage: args.user_message || args.userMessage || "",
              context: { interviewId: contextRef.current?.interviewId },
            }),
          });

          const data = await response.json();
          const aiResponse =
            data.response ||
            "I didn't understand that. Could you please repeat?";


          wsRef.current?.send(
            JSON.stringify({
              type: "FunctionCallResponse",
              id: function_call_id,
              name: functionName,
              content: aiResponse,
            }),
          );
        } catch (err) {
          console.error("[Function Call] Error:", err);
          wsRef.current?.send(
            JSON.stringify({
              type: "FunctionCallResponse",
              id: function_call_id,
              name: functionName,
              content: "I'm having trouble connecting. Please try again.",
            }),
          );
        }
      }
    },
    [apiEndpoint],
  );

  const handleDeepgramMessage = useCallback(
    (message) => {
      switch (message.type) {
        case "UserStartedSpeaking":
          setIsUserSpeaking(true);
          // Stop agent audio and clear any queued output when user starts speaking
          stopPlayback();
          queuedBlobsRef.current = [];
          queuedTextRef.current = [];
          // Do NOT cancel the fallback timer here — the user may just be
          // continuing to speak and we want to accumulate their full message.
          // The debounced timer in ConversationText handles re-scheduling.
          if (window.speakMode === "normal") {
            window.speechTurnId = (window.speechTurnId || 0) + 1;
          }
          break;

        case "UserStoppedSpeaking":
          setIsUserSpeaking(false);
          break;

        case "AgentStartedSpeaking":
          if (window.speakMode === "normal" || !window.isSpacePressed) {
            setIsAgentSpeaking(true);
          }
          break;

        case "AgentStoppedSpeaking":
          if (window.speakMode === "normal" || !window.isSpacePressed) {
            setIsAgentSpeaking(false);
          }
          break;

        case "ConversationText":
          if (message.role === "user") {
            if (isDuplicateConversationText("user", message.content)) break;

            lastUserTranscriptRef.current = message.content;
            // Accumulate transcript fragments so the fallback sends the full message
            const incoming = (message.content || "").trim();
            if (accumulatedTranscriptRef.current) {
              const normAcc = normalizeText(accumulatedTranscriptRef.current);
              const normInc = normalizeText(incoming);
              if (normInc.startsWith(normAcc)) {
                // Deepgram sent a longer version – replace
                accumulatedTranscriptRef.current = incoming;
              } else if (!normAcc.startsWith(normInc)) {
                // Genuinely new fragment – append
                accumulatedTranscriptRef.current += " " + incoming;
              }
            } else {
              accumulatedTranscriptRef.current = incoming;
            }
            onTranscript?.(message.content);

            // Debounced fallback: reset timer on each fragment so we wait
            // until the user stops speaking before calling the backend.
            // Only bump the turn ID on the *first* fragment (when fallback
            // hasn't fired yet) to avoid canceling an in-flight fallback.
            if (fallbackFiredRef.current) {
              // Previous turn's fallback already ran — start a fresh turn
              fallbackTurnIdRef.current += 1;
              functionCallReceivedRef.current = false;
              fallbackFiredRef.current = false;
            } else if (!functionCallTimeoutRef.current) {
              // Very first fragment for this turn
              fallbackTurnIdRef.current += 1;
              functionCallReceivedRef.current = false;
            }
            const currentTurnId = fallbackTurnIdRef.current;

            if (functionCallTimeoutRef.current) {
              clearTimeout(functionCallTimeoutRef.current);
            }
            functionCallTimeoutRef.current = setTimeout(async () => {
              functionCallTimeoutRef.current = null;
              if (
                !functionCallReceivedRef.current &&
                fallbackTurnIdRef.current === currentTurnId &&
                accumulatedTranscriptRef.current
              ) {

                fallbackFiredRef.current = true;
                const transcript = accumulatedTranscriptRef.current.trim();
                // Don't clear accumulated yet — only clear after successful send
                try {
                  const endpoint =
                    apiEndpoint || `${API_BASE_URL}/api/interview/voice-agent-response`;
                  const response = await fetch(endpoint, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({
                      userMessage: transcript,
                      context: { interviewId: contextRef.current?.interviewId },
                    }),
                  });
                  if (!response.ok) {
                    console.error("[Fallback] Backend returned error:", response.status);
                    return;
                  }
                  const data = await response.json();
                  const aiResponse =
                    data.response ||
                    "I didn't understand that. Could you please repeat?";
                  // Clear accumulated transcript now that we've successfully processed it
                  accumulatedTranscriptRef.current = "";
                  lastUserTranscriptRef.current = "";
                  // Only inject if we're still on the same turn and WS is open
                  if (
                    fallbackTurnIdRef.current === currentTurnId &&
                    wsRef.current?.readyState === WebSocket.OPEN
                  ) {
                    wsRef.current.send(
                      JSON.stringify({
                        type: "InjectAgentMessage",
                        message: aiResponse,
                      }),
                    );
                  }
                } catch (err) {
                  console.error("[Fallback] Error:", err);
                }
              }
            }, 4000);
          } else if (message.role === "agent" || message.role === "assistant") {
            if (isDuplicateConversationText("agent", message.content)) break;

            if (window.speakMode !== "normal" && window.isSpacePressed) {
              queuedTextRef.current.push(message.content);
            } else {
              onAgentMessage?.(message.content);
            }
          }
          break;

        case "AgentAudioDone":
          break;

        case "FunctionCallRequest":
          functionCallReceivedRef.current = true;
          fallbackFiredRef.current = true; // Prevent fallback from firing
          if (functionCallTimeoutRef.current) {
            clearTimeout(functionCallTimeoutRef.current);
            functionCallTimeoutRef.current = null;
          }
          // Clear accumulated transcript since the function call will handle it
          accumulatedTranscriptRef.current = "";
          lastUserTranscriptRef.current = "";
          // Deepgram sends function calls in a `functions` array
          if (Array.isArray(message.functions)) {
            for (const fn of message.functions) {
              handleFunctionCall(fn);
            }
          } else {
            // Fallback: treat the message itself as function call data
            handleFunctionCall(message);
          }
          break;

        case "Welcome":
          console.log(
            "[Deepgram Voice Agent] Session started:",
            message.session_id || message.request_id,
          );
          break;

        case "Error":
          console.error(
            "[Deepgram Voice Agent] Error:",
            message.description || message.message,
          );
          onError?.(message.description || message.message);
          break;

        default:
          break;
      }
    },
    [
      onTranscript,
      onAgentMessage,
      onError,
      handleFunctionCall,
      isDuplicateConversationText,
      normalizeText,
      stopPlayback,
      apiEndpoint,
    ],
  );

  // Start streaming microphone audio to Deepgram
  const startAudioStreaming = useCallback(
    (stream, ws) => {
      try {
        const audioContext = new (
          window.AudioContext || window.webkitAudioContext
        )({
          sampleRate: 16000,
        });
        audioContextRef.current = audioContext;

        const source = audioContext.createMediaStreamSource(stream);
        const processor = audioContext.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        let isSpeakingState = false;
        let quietFrames = 0;

        processor.onaudioprocess = (e) => {
          if (ws.readyState === WebSocket.OPEN) {
            let inputData = e.inputBuffer.getChannelData(0);

            // Mute the microphone input to Deepgram unless spacebar is pressed OR speakMode is 'normal'
            // We must send silent audio (zeros) instead of nothing to prevent Deepgram from timing out
            if (window.speakMode !== "normal" && !window.isSpacePressed) {
              inputData = new Float32Array(inputData.length);
            }

            // Local user voice activity detection for the visualizer
            let sumSquare = 0;
            for (let i = 0; i < inputData.length; i++) {
              sumSquare += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sumSquare / inputData.length);

            if (rms > 0.015) {
              // Threshold for speech
              quietFrames = 0;
              if (!isSpeakingState) {
                isSpeakingState = true;
                setIsUserSpeaking(true);
              }
            } else {
              quietFrames++;
              if (quietFrames > 4 && isSpeakingState) {
                // About 1 second of quiet
                isSpeakingState = false;
                setIsUserSpeaking(false);
              }
            }

            // Mute the agent playback while spacebar is held down (only in 'hold' mode)
            if (
              window.speakMode !== "normal" &&
              window.isSpacePressed &&
              playbackContextRef.current &&
              playbackContextRef.current.state === "running"
            ) {
              playbackContextRef.current.suspend();
            } else if (
              (window.speakMode === "normal" || !window.isSpacePressed) &&
              playbackContextRef.current &&
              playbackContextRef.current.state === "suspended"
            ) {
              playbackContextRef.current.resume();
            }

            // Convert float32 to int16
            const pcm16 = new Int16Array(inputData.length);
            for (let i = 0; i < inputData.length; i++) {
              const s = Math.max(-1, Math.min(1, inputData[i]));
              pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }
            ws.send(pcm16.buffer);
          }
        };

        source.connect(processor);
        processor.connect(audioContext.destination);
      } catch (err) {
        console.error("[Audio Streaming] Error:", err);
        onError?.("Failed to start audio streaming");
      }
    },
    [onError],
  );

  const flushAgentQueues = useCallback(() => {
    // Release all queued text
    while (queuedTextRef.current.length > 0) {
      const text = queuedTextRef.current.shift();
      onAgentMessage?.(text);
    }
    // Release all queued audio
    if (queuedBlobsRef.current.length > 0) {
      setIsAgentSpeaking(true);
    }
    while (queuedBlobsRef.current.length > 0) {
      const blob = queuedBlobsRef.current.shift();
      playAudioChunk(blob);
    }
  }, [onAgentMessage, playAudioChunk]);

  const cleanup = useCallback(() => {
    if (keepAliveIntervalRef.current) {
      clearInterval(keepAliveIntervalRef.current);
    }
    if (functionCallTimeoutRef.current) {
      clearTimeout(functionCallTimeoutRef.current);
      functionCallTimeoutRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (audioContextRef.current) {
      if (audioContextRef.current.state !== "closed") {
        audioContextRef.current.close().catch(console.error);
      }
      audioContextRef.current = null;
    }
    if (playbackContextRef.current) {
      if (playbackContextRef.current.state !== "closed") {
        playbackContextRef.current.close().catch(console.error);
      }
      playbackContextRef.current = null;
    }
    nextPlayTimeRef.current = 0;

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    accumulatedTranscriptRef.current = "";
    lastUserTranscriptRef.current = "";
    fallbackFiredRef.current = false;
    functionCallReceivedRef.current = false;
    setIsConnected(false);
    setIsAgentSpeaking(false);
    setIsUserSpeaking(false);
  }, []);

  const disconnect = useCallback(() => {
    clearTimeout(retryTimer.current);
    activeConnectionIdRef.current += 1;
    isConnectingRef.current = false;
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    cleanup();
  }, [cleanup]);

  const connect = useCallback(
    async function connectSession({ systemPrompt, context = {} }, retry = 0) {
      if (isConnectingRef.current) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }

      // Generate a dynamic greeting to start the interview immediately
      let greetingMsg =
        "Hello... and welcome to your session. I am your AI interviewer. Let's take our time... and get to know you. Could you please introduce yourself?";
      if (context?.mode === "job" && context?.role) {
        const companyLabel =
          (context?.companyName || "").toString().trim() ||
          (context?.companyProfile?.name || "").toString().trim();
        const companyContext = companyLabel ? ` at ${companyLabel}` : "";
        greetingMsg = `Hello... and welcome to your job interview for the ${context.role} position${companyContext}. I am your AI interviewer. Let's take our time... and get to know you. Could you please... introduce yourself?`;
      } else if (context?.mode === "prepare" && context?.subject) {
        greetingMsg = `Hello... and welcome to your preparation session covering ${context.subject}. Let's test your skills... and provide interactive feedback. Could you start by telling me... your comfort level with ${context.topic}?`;
      } else if (context?.mode === "coding") {
        const lang = (context?.language || "Python").toString().trim();
        const diff = (context?.difficulty || "medium").toString().trim();
        greetingMsg = `Hello... and welcome to your coding interview. Today... we will be solving ${diff} level problems in ${lang}. I have presented your first problem on the screen. Please take your time to read it carefully... and feel free to discuss your approach or ask questions. Type your solution in the editor when you are ready... and click Submit.`;
      }

      if (context.restoredTurns?.length) {
        greetingMsg = "Welcome back. Let's continue your session.";

      }
      let finalPrompt = systemPrompt
        ? systemPrompt +
          "\n\nCRITICAL INSTRUCTION: You are a professional, soft-spoken, feminine AI interviewer. Speak very gently, calmly, and slowly. ALWAYS use short, concise sentences. Use ellipses (...) and commas frequently to mimic natural, human-like pauses in your speech. Never generate long paragraphs. Keep responses conversational and brief. Wait patiently for the candidate to answer. Ask ONE question at a time. Provide interactive feedback (e.g. 'That is a great point...') to their answers. Do NOT use Markdown or any special formatting characters. Never output asterisks (*)."
        : "You are a professional, calm, soft-spoken, and friendly feminine AI interviewer. Speak very slowly, gently, and clearly. ALWAYS use short, concise sentences. Use ellipses (...) and commas frequently to mimic natural, human-like pauses. Keep responses conversational and brief. Never generate long paragraphs. Ask one question at a time and wait for the candidate to answer before moving on. Provide interactive, conversational feedback to their answers. Do NOT use Markdown or any special formatting characters. Never output asterisks (*).";

      if (context.restoredTurns?.length) {
        finalPrompt += `\nEarlier transcript: ${JSON.stringify(context.restoredTurns.slice(-8))}`;
      }
      // For coding interviews, force the agent to ALWAYS call our backend function
      // instead of generating its own responses (prevents problem desync)
      if (context?.mode === "coding") {
        finalPrompt +=
          "\n\nEXTREMELY IMPORTANT: This is a coding interview. You MUST call the get_ai_response function for EVERY candidate message. Do NOT generate your own interview questions, problems, or responses under any circumstances. Your only role is to pass the user's exact spoken message to the get_ai_response function and speak the response you receive back from it. Never invent a problem. Never deviate from the function result." +
          "\n\nSPEAKING STYLE FOR CODE REVIEWS: When reviewing submitted code, NEVER read a long analysis all at once. Instead, speak like a real human interviewer: give a brief initial reaction in just 2-3 sentences, then ask ONE specific follow-up question. Wait for the candidate to answer before saying more. Keep each turn short and conversational. Never list scores or sections like Correctness, Time Complexity, etc. in one monologue.";
      }

      const connectionId = ++activeConnectionIdRef.current;
      const reconnect = () => {
        if (retry >= 3 || connectionId !== activeConnectionIdRef.current) return;
        retryTimer.current = setTimeout(() => {
          if (connectionId === activeConnectionIdRef.current) {
            void connectSession({ systemPrompt, context }, retry + 1);
          }
        }, 1500 * (2 ** retry));
      };
      try {
        isConnectingRef.current = true;
        setIsLoading(true);
        contextRef.current = context;

        // Request microphone access
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        if (connectionId !== activeConnectionIdRef.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        mediaStreamRef.current = stream;
        const token = context.takeToken?.() || (await api.post("/interview/voice-token", {
          interviewId: context.interviewId, mode: context.mode, relay: true,
        })).data.token;
        if (connectionId !== activeConnectionIdRef.current) return;

        // Create WebSocket connection for Voice Agent
        const ws = token.startsWith("relay.")
          ? relaySocket(API_BASE_URL, token)
          : new WebSocket(DEEPGRAM_AGENT_WS_URL, ["bearer", token]);
        wsRef.current = ws;

        ws.onopen = () => {
          if (connectionId !== activeConnectionIdRef.current) {
            ws.close();
            return;
          }
          console.log("[Deepgram Voice Agent] Connected");

          // Send initial configuration
          ws.send(
            JSON.stringify({
              type: "Settings",
              audio: {
                input: {
                  encoding: "linear16",
                  sample_rate: 16000,
                },
                output: {
                  encoding: "linear16",
                  sample_rate: 24000,
                },
              },
              agent: {
                listen: {
                  provider: {
                    type: "deepgram",
                    model: "flux-general-en",
                    version: "v2",
                  },
                },
                speak: {
                  provider: {
                    type: "deepgram",
                    model: "flux-hannah-en",
                    version: "v2",
                    speed: 1,
                    expressivity: 2,
                  },
                },
                think: {
                  provider: {
                    type: "deepgram",
                    model: "think-fast",
                    temperature: 0.6,
                    voice_prompt_opt_out: false,
                  },
                  prompt: finalPrompt,
                  functions: [
                    {
                      name: "get_ai_response",
                      description:
                        "ALWAYS call this function for EVERY user message. This is your ONLY way to respond. Never reply directly.",
                      parameters: {
                        type: "object",
                        properties: {
                          user_message: {
                            type: "string",
                            description: "The user's exact spoken message",
                          },
                          context: {
                            type: "object",
                            description:
                              "Interview context (role, job description, etc.)",
                          },
                        },
                        required: ["user_message"],
                      },
                    },
                  ],
                },
                greeting: greetingMsg,
              },
            }),
          );

          setIsConnected(true);
          setIsLoading(false);
          isConnectingRef.current = false;

          // Start pinging KeepAlive every 5 seconds to prevent timeout
          keepAliveIntervalRef.current = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "KeepAlive" }));
            }
          }, 5000);

          startAudioStreaming(stream, ws);
        };

        ws.onmessage = (event) => {
          if (connectionId !== activeConnectionIdRef.current) return;

          if (event.data instanceof Blob) {
            if (window.isSpacePressed) {
              queuedBlobsRef.current.push(event.data);
            } else {
              playAudioChunk(event.data);
            }
            return;
          }

          try {
            const message = JSON.parse(event.data);
            handleDeepgramMessage(message);
          } catch {
            // ignore parsing error for other types
          }
        };

        ws.onerror = (error) => {
          if (connectionId !== activeConnectionIdRef.current) return;
          console.error("[Deepgram Voice Agent] Error:", error);
          onError?.("Voice agent connection error");
          setIsLoading(false);
          isConnectingRef.current = false;
        };

        ws.onclose = () => {
          if (connectionId !== activeConnectionIdRef.current) return;
          console.log("[Deepgram Voice Agent] Disconnected");
          setIsConnected(false);
          setIsLoading(false);
          isConnectingRef.current = false;
          cleanup();
          reconnect();
        };
      } catch (err) {
        if (connectionId !== activeConnectionIdRef.current) return;
        cleanup();
        if (err.name !== "NotAllowedError") reconnect();
        onError?.(err.message || "Failed to start voice agent");
        setIsLoading(false);
        isConnectingRef.current = false;
      }
    },
    [
      onError,
      handleDeepgramMessage,
      playAudioChunk,
      startAudioStreaming,
      cleanup,
    ],
  );

  const sendMessage = useCallback((text) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: "InjectAgentMessage",
          message: text,
        }),
      );
    }
  }, []);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  return {
    connect,
    disconnect,
    sendMessage,
    flushAgentQueues,
    isConnected,
    isLoading,
    isAgentSpeaking,
    isUserSpeaking,
  };
}
