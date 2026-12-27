import { useState, useRef, useCallback } from "react";

import api from "../lib/api";

export function useDeepgramTTS() {
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const audioRef = useRef(null);
  const abortRef = useRef(false);

  const stop = useCallback(() => {
    abortRef.current = true;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    setIsSpeaking(false);
    setIsSynthesizing(false);
  }, []);

  const speak = useCallback(
    async (text) => {
      stop();
      abortRef.current = false;
      if (!text?.trim()) return;

      setIsSynthesizing(true);
      try {
        const { data: blob } = await api.post("/interview/tts", { text }, { responseType: "blob" });
        if (abortRef.current) return;

        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audioRef.current = audio;

        setIsSynthesizing(false);
        setIsSpeaking(true);

        audio.onended = () => {
          URL.revokeObjectURL(url);
          audioRef.current = null;
          setIsSpeaking(false);
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          audioRef.current = null;
          setIsSpeaking(false);
        };

        await audio.play();
      } catch (err) {
        if (!abortRef.current) console.error("[DeepgramTTS]", err);
        setIsSynthesizing(false);
        setIsSpeaking(false);
      }
    },
    [stop],
  );

  // isModelLoading is always false — Deepgram requires no local model download
  return { speak, stop, isSpeaking, isSynthesizing, isModelLoading: false };
}
