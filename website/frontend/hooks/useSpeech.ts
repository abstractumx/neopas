"use client";
// Thin wrapper over the browser Web Speech API (recognition + synthesis). No audio leaves the
// browser through this site: the browser's own speech service produces the transcript.
import { useCallback, useEffect, useRef, useState } from "react";

interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechProblem = "denied" | "not-heard";

function recognitionCtor(): (new () => RecognitionLike) | undefined {
  const w = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function useSpeech(onTranscript: (text: string) => void, onProblem: (p: SpeechProblem) => void) {
  // null until mounted, so server and first client render agree.
  const [supported, setSupported] = useState<boolean | null>(null);
  const [listening, setListening] = useState(false);
  const active = useRef<RecognitionLike | null>(null);
  const handlers = useRef({ onTranscript, onProblem });
  handlers.current = { onTranscript, onProblem };

  useEffect(() => {
    setSupported(Boolean(recognitionCtor()));
    return () => {
      active.current?.abort();
      window.speechSynthesis?.cancel();
    };
  }, []);

  const stop = useCallback(() => active.current?.stop(), []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || active.current) return;
    window.speechSynthesis?.cancel();
    const rec = new Ctor();
    let heard = false;
    let failed = false;
    rec.lang = navigator.language || "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const text = e.results[0]?.[0]?.transcript?.trim();
      if (text) {
        heard = true;
        handlers.current.onTranscript(text);
      }
    };
    rec.onerror = (e) => {
      failed = true;
      if (e.error === "aborted") return;
      handlers.current.onProblem(e.error === "not-allowed" || e.error === "service-not-allowed" ? "denied" : "not-heard");
    };
    rec.onend = () => {
      active.current = null;
      setListening(false);
      if (!heard && !failed) handlers.current.onProblem("not-heard");
    };
    active.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      active.current = null;
      setListening(false);
    }
  }, []);

  const speak = useCallback((text: string) => {
    const synth = window.speechSynthesis;
    if (!synth || !text) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || "en-US";
    synth.speak(u);
  }, []);

  return { supported, listening, start, stop, speak };
}
