"use client";
import { useState } from "react";
import { ApiClientError, callApi, goToLogin } from "../../api";
import { rememberAccount } from "../../hooks/useAccount";
import { forgetRecommendations } from "../../hooks/useRecommendations";
import { fmt, m } from "../../messages";
import type { AgeGroup, ProfileDTO, VenueType } from "@shared/types";
import { AGE_GROUPS, MAX_PROFILE_CITIES, MAX_PROFILE_GENRES, NIGHT_TYPES } from "@shared/validation";

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function Chips({ legend, hint, name, options, chosen, max, onToggle }: {
  legend: string; hint?: string; name: string; options: { value: string; label: string }[]; chosen: string[]; max?: number; onToggle(value: string): void;
}) {
  const full = max !== undefined && chosen.length >= max;
  return (
    <fieldset className="taste__group">
      <legend className="label">{legend}</legend>
      {options.length ? (
        <div className="chips">
          {options.map((o) => (
            <label key={o.value} className="chip">
              <input type="checkbox" name={name} value={o.value} checked={chosen.includes(o.value)} disabled={full && !chosen.includes(o.value)} onChange={() => onToggle(o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="muted">{m.taste.none}</p>
      )}
      {hint && options.length ? <p className="field__hint">{hint}</p> : null}
    </fieldset>
  );
}

/**
 * The taste profile: music, age group, kind of night, cities. Every answer is optional and
 * none of them is ever a condition for buying. Used as the one-screen step after an account
 * is confirmed (`next` given: where to go afterwards, with a "Not now" button) and as a
 * section of the account page. `choices` are the catalogue's own genres and cities.
 */
export function TasteForm({ profile, choices, next }: { profile: ProfileDTO; choices: { genres: string[]; cities: string[] }; next?: string }) {
  // Only what can still be chosen: an answer the catalogue no longer has is dropped on save.
  const [genres, setGenres] = useState(() => profile.genres.filter((g) => choices.genres.includes(g)));
  const [cities, setCities] = useState(() => profile.cities.filter((c) => choices.cities.includes(c)));
  const [ageGroup, setAgeGroup] = useState<AgeGroup | null>(profile.age_group);
  const [nights, setNights] = useState<VenueType[]>(profile.night_types);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const edit = <T,>(apply: (value: T) => void) => (value: T) => {
    apply(value);
    setSaved(false);
  };

  async function send(answers: boolean) {
    setBusy(true);
    setError("");
    try {
      // "Not now" sends nothing to store: it only records that the step was seen.
      const user = await callApi("PUT /api/v1/me/profile", { body: answers ? { genres, age_group: ageGroup, night_types: nights, cities } : {} });
      rememberAccount(user);
      forgetRecommendations();
      if (next) return window.location.assign(next);
      setSaved(true);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "auth_required") return goToLogin();
      // Skipping must never get in the way: on to where the visitor was going.
      if (!answers && next) return window.location.assign(next);
      setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
    }
    setBusy(false);
  }

  return (
    <form className="form taste" onSubmit={(e) => { e.preventDefault(); void send(true); }}>
      <Chips
        legend={m.taste.genres} name="genres" hint={fmt(m.taste.upTo, { n: MAX_PROFILE_GENRES })} max={MAX_PROFILE_GENRES}
        options={choices.genres.map((g) => ({ value: g, label: g }))} chosen={genres} onToggle={edit((g: string) => setGenres(toggle(genres, g)))}
      />
      <fieldset className="taste__group">
        <legend className="label">{m.taste.age}</legend>
        <div className="chips">
          {[...AGE_GROUPS, null].map((group) => (
            <label key={group ?? "none"} className="chip">
              <input type="radio" name="age_group" value={group ?? ""} checked={ageGroup === group} onChange={() => edit(setAgeGroup)(group)} />
              <span>{group ? group.replace("-", "–") : m.taste.ageNone}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Chips
        legend={m.taste.nights} name="night_types"
        options={NIGHT_TYPES.map((t) => ({ value: t, label: t === "club" ? m.taste.club : m.taste.festival }))}
        chosen={nights} onToggle={edit((t: string) => setNights(toggle(nights, t as VenueType)))}
      />
      <Chips
        legend={m.taste.cities} name="cities" hint={fmt(m.taste.upTo, { n: MAX_PROFILE_CITIES })} max={MAX_PROFILE_CITIES}
        options={choices.cities.map((c) => ({ value: c, label: c }))} chosen={cities} onToggle={edit((c: string) => setCities(toggle(cities, c)))}
      />
      <div className="taste__actions">
        <button type="submit" className={`btn${next ? " btn--primary" : ""}`} disabled={busy}>{busy ? m.taste.saving : m.taste.save}</button>
        {next ? <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => void send(false)}>{m.taste.skip}</button> : null}
      </div>
      {saved ? <p className="notice notice--ok" role="status">{m.taste.saved}</p> : null}
      <p className="form-error" role="alert">{error}</p>
    </form>
  );
}
