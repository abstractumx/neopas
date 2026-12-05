"use client";
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const read = () => document.cookie.split("; ").includes("signed_in=1");

/**
 * Whether this browser holds the "signed_in" hint cookie. A display hint only (the server
 * decides what a request may do); false while server-rendering, so static pages stay static.
 */
export function useSignedIn(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
