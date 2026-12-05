"use client";
import { useEffect, useSyncExternalStore } from "react";
import { callApi } from "../api";

// What gives this account early access: the early-bird lists it is on, and an active pass.
// One load per page, shared by every component that asks, so joining a list in one place
// opens the buy form in another.
interface Access { events: ReadonlySet<string>; pass: boolean }

let access: Access | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function set(next: Access) {
  access = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

async function load() {
  const [mine, pass] = await Promise.all([
    callApi("GET /api/v1/me/early-birds").catch(() => ({ events: [] as string[] })),
    callApi("GET /api/v1/me/pass").catch(() => null),
  ]);
  set({ events: new Set(mine.events), pass: pass !== null });
}

export async function joinEarlyBirdList(slug: string): Promise<void> {
  await callApi("POST /api/v1/events/{slug}/early-bird", { params: { slug } });
  set({ events: new Set([...(access?.events ?? []), slug]), pass: access?.pass ?? false });
}

export async function leaveEarlyBirdList(slug: string): Promise<void> {
  await callApi("DELETE /api/v1/events/{slug}/early-bird", { params: { slug } });
  set({ events: new Set([...(access?.events ?? [])].filter((s) => s !== slug)), pass: access?.pass ?? false });
}

/**
 * `enabled` = this visitor has an account that may buy and the answer matters (an event with
 * early access not yet in public sale). Only for deciding what to show: checkout decides.
 */
export function useEarlyBirds(enabled: boolean): { ready: boolean; onList(slug: string): boolean; hasPass: boolean } {
  const current = useSyncExternalStore(subscribe, () => access, () => undefined);
  useEffect(() => {
    if (enabled) loading ??= load();
  }, [enabled]);
  return {
    ready: current !== undefined,
    onList: (slug) => current?.events.has(slug) ?? false,
    hasPass: current?.pass ?? false,
  };
}
