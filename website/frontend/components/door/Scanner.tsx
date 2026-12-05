"use client";
import { useRef, useState } from "react";
import { ApiClientError, callApi } from "../../api";
import { useQrScanner } from "../../hooks/useQrScanner";
import { fmt, m } from "../../messages";
import type { ScanResult } from "@shared/types";

export interface ScanEvent {
  slug: string;
  label: string;
}

type Shown = { tone: "valid" | "bad" | "idle"; title: string; detail: string };

const IDLE: Shown = { tone: "idle", title: "", detail: m.scan.ready };
const SAME_CODE_PAUSE_MS = 4000;

function describe(r: ScanResult, events: ScanEvent[]): Shown {
  switch (r.result) {
    case "valid":
      return { tone: "valid", title: m.scan.valid, detail: r.pass ? m.scan.validPassDetail : fmt(m.scan.validDetail, { type: r.ticket_type }) };
    case "already_used":
      return { tone: "bad", title: m.scan.used, detail: fmt(m.scan.usedDetail, { time: new Date(r.used_at).toLocaleString() }) };
    case "wrong_event":
      return {
        tone: "bad",
        title: m.scan.wrongEvent,
        detail: fmt(m.scan.wrongEventDetail, { event: events.find((e) => e.slug === r.ticket_event)?.label ?? r.ticket_event }),
      };
    case "live_code_required":
      return { tone: "bad", title: m.scan.liveRequired, detail: m.scan.liveRequiredDetail };
    case "expired_code":
      return { tone: "bad", title: m.scan.expired, detail: m.scan.expiredDetail };
    case "no_pass":
      return { tone: "bad", title: m.scan.noPass, detail: m.scan.noPassDetail };
    case "no_reservation":
      return { tone: "bad", title: m.scan.noReservation, detail: m.scan.noReservationDetail };
    default:
      return { tone: "bad", title: m.scan.unknown, detail: m.scan.unknownDetail };
  }
}

export function Scanner({ authed: initialAuthed, events }: { authed: boolean; events: ScanEvent[] }) {
  const [authed, setAuthed] = useState(initialAuthed);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [event, setEvent] = useState(events[0]?.slug ?? "");
  const [manual, setManual] = useState("");
  const [shown, setShown] = useState<Shown>(IDLE);
  const video = useRef<HTMLVideoElement>(null);
  const busy = useRef(false);
  const last = useRef({ code: "", at: 0 });
  const eventRef = useRef(event);
  eventRef.current = event;

  async function check(code: string, typed = false) {
    const now = Date.now();
    if (busy.current || !eventRef.current) return;
    if (!typed && code === last.current.code && now - last.current.at < SAME_CODE_PAUSE_MS) return;
    busy.current = true;
    last.current = { code, at: now };
    try {
      const result = await callApi("POST /api/scan", { body: { code, event: eventRef.current } });
      const next = describe(result, events);
      setShown(next);
      navigator.vibrate?.(next.tone === "valid" ? 80 : [120, 60, 120]);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        scanner.stop();
        setAuthed(false);
        setPinError(m.scan.sessionExpired);
      } else {
        setShown({ tone: "bad", title: m.scan.error, detail: err instanceof ApiClientError ? err.message : m.buy.genericError });
      }
    } finally {
      busy.current = false;
    }
  }

  const scanner = useQrScanner(video, (code) => void check(code));

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setPinError("");
    try {
      await callApi("POST /api/scan/login", { body: { pin } });
      setPin("");
      setAuthed(true);
    } catch (err) {
      setPinError(err instanceof ApiClientError ? err.message : m.buy.genericError);
    }
  }

  if (!authed) {
    return (
      <form className="scan" onSubmit={login}>
        <div>
          <label className="field-label label" htmlFor="pin">{m.scan.pinLabel}</label>
          <div className="field-row">
            <input
              id="pin"
              className="input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              required
            />
            <button type="submit" className="btn btn--primary">{m.scan.pinButton}</button>
          </div>
        </div>
        <p className="form-error" role="alert">{pinError}</p>
      </form>
    );
  }

  if (!events.length) return <p className="notice">{m.scan.noEvents}</p>;

  return (
    <div className="scan">
      <div>
        <label className="field-label label" htmlFor="scan-event">{m.scan.event}</label>
        <select id="scan-event" className="input scan__select" value={event} onChange={(e) => { setEvent(e.target.value); setShown(IDLE); }}>
          {events.map((e) => <option key={e.slug} value={e.slug}>{e.label}</option>)}
        </select>
      </div>

      <div className={`result${shown.tone === "valid" ? " result--valid" : shown.tone === "bad" ? " result--bad" : ""}`} role="status" aria-live="assertive">
        {shown.title ? <b>{shown.title}</b> : null}
        <span>{shown.detail}</span>
      </div>

      <div className="scan__video" hidden={!scanner.running}>
        <video ref={video} muted playsInline />
      </div>
      {scanner.failed ? <p className="notice notice--error">{m.scan.cameraError}</p> : null}
      <button type="button" className="btn btn--primary btn--block" onClick={() => (scanner.running ? scanner.stop() : void scanner.start())}>
        {scanner.running ? m.scan.stop : m.scan.start}
      </button>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (manual.trim()) void check(manual.trim(), true);
          setManual("");
        }}
      >
        <label className="field-label label" htmlFor="manual-code">{m.scan.manualLabel}</label>
        <div className="field-row">
          <input id="manual-code" className="input" value={manual} onChange={(e) => setManual(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
          <button type="submit" className="btn">{m.scan.manualButton}</button>
        </div>
      </form>
    </div>
  );
}
