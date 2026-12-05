"use client";
import { useRef, useState } from "react";
import { ApiClientError, campaignFromUrl, callApi, redirectForAccount } from "../../api";
import { useAccount } from "../../hooks/useAccount";
import { useSpeech } from "../../hooks/useSpeech";
import { AccountGate } from "../account/AccountGate";
import { fmt, m } from "../../messages";
import { formatMoney } from "@shared/money";
import { formatDay } from "@shared/time";
import type { CheckoutRequest, VoiceOrderDTO, VoiceOrderRequest, VoiceTurn } from "@shared/types";
import { MAX_TRANSCRIPT } from "@shared/validation";

type Match = Extract<VoiceOrderDTO, { status: "match" }>;

export function VoiceBuy() {
  const history = useRef<VoiceTurn[]>([]);
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [match, setMatch] = useState<Match | null>(null);
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [age, setAge] = useState(false);
  const [payError, setPayError] = useState("");
  const [paying, setPaying] = useState(false);
  const { problem } = useAccount();

  const speech = useSpeech(
    (transcript) => void ask(transcript),
    (problem) => {
      setReply(problem === "denied" ? m.voice.micDenied : m.voice.notHeard);
      setTyping(true);
    },
  );

  async function ask(transcript: string) {
    const said = transcript.trim().slice(0, MAX_TRANSCRIPT);
    if (!said || busy) return;
    setHeard(said);
    setReply("");
    setMatch(null);
    setAge(false);
    setPayError("");
    setBusy(true);
    try {
      const body: VoiceOrderRequest = {
        transcript: said,
        history: history.current.slice(-6),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      const res = await callApi("POST /api/v1/voice-order", { body });
      const spoken = res.status === "match" ? res.summary : res.status === "clarify" ? res.question : res.message;
      history.current = [...history.current, { role: "user", content: said }, { role: "assistant", content: spoken }];
      setReply(spoken);
      speech.speak(spoken);
      if (res.status === "match") setMatch(res);
    } catch (err) {
      setReply(err instanceof ApiClientError ? err.message : m.buy.genericError);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    history.current = [];
    setMatch(null);
    setHeard("");
    setReply("");
  }

  // The only path to payment: the signed-in buyer presses Pay. The model's answer alone
  // never creates a checkout, and the checkout endpoint refuses anyone without an account.
  async function pay() {
    if (!match) return;
    if (match.details.min_age > 18 && !age) return setPayError(m.buy.needAge);
    setPaying(true);
    setPayError("");
    try {
      const body: CheckoutRequest = {
        event: match.event,
        ticket_type: match.ticket_type,
        quantity: match.quantity,
        campaign: campaignFromUrl(),
        age_confirmed: match.details.min_age > 18 ? true : undefined,
      };
      const { url } = await callApi("POST /api/v1/checkout", { body });
      window.location.assign(url);
    } catch (err) {
      if (redirectForAccount(err)) return;
      setPayError(err instanceof ApiClientError ? err.message : m.buy.genericError);
      setPaying(false);
    }
  }

  const showText = typing || speech.supported === false;

  return (
    <section className="voice" aria-labelledby="voice-title">
      <h2 id="voice-title" className="sr-only">{m.voice.title}</h2>
      <div className="voice__row">
        {speech.supported !== false ? (
          <button
            type="button"
            className="btn voice__mic"
            aria-pressed={speech.listening}
            disabled={busy}
            onClick={() => (speech.listening ? speech.stop() : speech.start())}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
            <span className="level" aria-hidden="true"><i /><i /><i /><i /></span>
            {busy ? m.voice.thinking : speech.listening ? m.voice.listening : m.voice.start}
          </button>
        ) : null}
        <p className="voice__hint">{speech.supported === false ? m.voice.unsupported : m.voice.hint}</p>
      </div>

      {showText ? (
        <form
          className="voice__form"
          onSubmit={(e) => {
            e.preventDefault();
            void ask(text);
            setText("");
          }}
        >
          <label className="sr-only" htmlFor="voice-text">{m.voice.typeLabel}</label>
          <input
            id="voice-text"
            className="input"
            value={text}
            maxLength={MAX_TRANSCRIPT}
            placeholder={m.voice.typePlaceholder}
            onChange={(e) => setText(e.target.value)}
            autoComplete="off"
          />
          <button type="submit" className="btn" disabled={busy || !text.trim()}>{m.voice.send}</button>
        </form>
      ) : null}

      <div className="voice__log" aria-live="polite">
        {heard ? <p className="voice__heard">{m.voice.you}: “{heard}”</p> : null}
        {busy && speech.supported === false ? <p className="muted">{m.voice.thinking}</p> : null}
        {reply ? <p className="voice__reply">{reply}</p> : null}
      </div>

      {match ? (
        <div className="voice__confirm">
          <h3 className="label label--accent">{m.voice.confirmTitle}</h3>
          <p><strong>{match.details.title}</strong> · {match.details.venue}</p>
          <p className="muted">{formatDay(match.details.date)}</p>
          <p>
            {fmt(m.voice.line, { quantity: match.quantity, ticket: match.details.ticket_name })} ·{" "}
            {formatMoney(match.details.unit_price.amount, match.details.unit_price.currency)}
          </p>
          {problem ? (
            <AccountGate problem={problem} purpose="tickets" returnTo={`/events/${match.event}`} />
          ) : (
            <>
          {match.details.min_age > 18 ? (
            <label className="check">
              <input type="checkbox" checked={age} onChange={(e) => { setAge(e.target.checked); setPayError(""); }} />
              <span>{fmt(m.buy.ageConfirm, { age: match.details.min_age })}</span>
            </label>
          ) : null}
          <div className="voice__actions">
            <button type="button" className="btn btn--primary btn--block" disabled={paying} onClick={pay}>
              {paying ? m.buy.paying : fmt(m.voice.pay, { total: formatMoney(match.details.total.amount, match.details.total.currency) })}
            </button>
            <button type="button" className="btn btn--quiet btn--block" disabled={paying} onClick={reset}>{m.voice.change}</button>
          </div>
          <p className="form-error" role="alert">{payError}</p>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
