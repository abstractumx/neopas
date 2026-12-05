import { isCurrencyCode } from "@shared/money";
import { DEFAULT_TIMEZONE, isValidTimeZone } from "@shared/time";

/** Read an env var at call time (never at import time, so builds work without secrets). */
export function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

export function defaultCurrency(): string {
  const c = (env("CURRENCY") ?? "eur").toLowerCase();
  return isCurrencyCode(c) ? c : "eur";
}

export function defaultTimezone(): string {
  const tz = env("SITE_TIMEZONE");
  return isValidTimeZone(tz) ? tz : DEFAULT_TIMEZONE;
}

/** Hours before doors until which a pass reservation can be cancelled (PASS_CANCEL_HOURS, default 24). */
export function passCancelHours(): number {
  const n = Number(env("PASS_CANCEL_HOURS") ?? 24);
  return Number.isFinite(n) && n >= 0 && n <= 720 ? n : 24;
}

export function siteUrl(fallbackOrigin?: string): string {
  return (env("SITE_URL") ?? fallbackOrigin ?? "https://neopas.com").replace(/\/+$/, "");
}
