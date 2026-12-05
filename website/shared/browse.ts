// Listing filters live in the path (/browse/<type>/<country>/<city>/<when>[/<cursor>]) rather
// than the query string, so every filtered view is a cacheable, statically regenerated page.
import type { EventFilters } from "./types";

export interface BrowseState extends EventFilters {
  cursor?: string;
}

const enc = (v: string) => encodeURIComponent(v.toLowerCase());

export function browsePath(s: BrowseState): string {
  const type = s.type === "club" ? "clubs" : s.type === "festival" ? "festivals" : "all";
  const country = s.country ? enc(s.country) : "all";
  const city = s.city ? enc(s.city) : "all";
  const when = s.tonight ? (s.pass ? "tonight-pass" : "tonight") : s.pass ? "pass" : "any";
  if (type === "all" && country === "all" && city === "all" && when === "any" && !s.cursor) return "/";
  return `/browse/${type}/${country}/${city}/${when}${s.cursor ? `/${encodeURIComponent(s.cursor)}` : ""}`;
}

/** Parses the catch-all segments; returns null for anything that is not a valid filter path. */
export function parseBrowsePath(segments: string[]): BrowseState | null {
  if (segments.length < 4 || segments.length > 5) return null;
  const [type, country, city, when, cursor] = segments.map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  const state: BrowseState = {};
  if (type === "clubs") state.type = "club";
  else if (type === "festivals") state.type = "festival";
  else if (type !== "all") return null;
  if (country !== "all") {
    if (!/^[a-z]{2}$/i.test(country)) return null;
    state.country = country.toUpperCase();
  }
  if (city !== "all") {
    if (!city || city.length > 120) return null;
    state.city = city;
  }
  if (when === "tonight" || when === "tonight-pass") state.tonight = true;
  else if (when !== "any" && when !== "pass") return null;
  if (when === "pass" || when === "tonight-pass") state.pass = true;
  if (cursor) {
    if (!/^[A-Za-z0-9_-]{1,400}$/.test(cursor)) return null;
    state.cursor = cursor;
  }
  return state;
}
