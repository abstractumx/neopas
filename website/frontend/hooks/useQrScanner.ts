"use client";
// Camera -> canvas -> jsQR. The decoder is loaded only when the camera starts.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const SCAN_INTERVAL_MS = 140;
const MAX_FRAME = 640;

export function useQrScanner(video: RefObject<HTMLVideoElement | null>, onCode: (code: string) => void) {
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const handler = useRef(onCode);
  handler.current = onCode;

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setRunning(false);
  }, [video]);

  const start = useCallback(async () => {
    setFailed(false);
    try {
      const [{ default: jsQR }, media] = await Promise.all([
        import("jsqr"),
        navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false }),
      ]);
      stream.current = media;
      const el = video.current;
      if (!el) return stop();
      el.srcObject = media;
      await el.play();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("no 2d context");
      setRunning(true);
      timer.current = setInterval(() => {
        if (!el.videoWidth) return;
        const scale = Math.min(1, MAX_FRAME / Math.max(el.videoWidth, el.videoHeight));
        canvas.width = Math.round(el.videoWidth * scale);
        canvas.height = Math.round(el.videoHeight * scale);
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "dontInvert" });
        if (hit?.data) handler.current(hit.data);
      }, SCAN_INTERVAL_MS);
    } catch {
      stop();
      setFailed(true);
    }
  }, [stop, video]);

  useEffect(() => stop, [stop]);

  return { running, failed, start, stop };
}
