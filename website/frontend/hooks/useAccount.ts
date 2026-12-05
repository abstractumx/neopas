"use client";
import { useEffect, useState } from "react";
import { callApi } from "../api";
import { useSignedIn } from "./useSignedIn";
import type { UserDTO } from "@shared/types";

/** What stands between this visitor and buying; null = nothing. */
export type AccountProblem = "anon" | "checking" | "unverified" | "age" | null;

// One request per page load, shared by every component that asks.
let pending: Promise<UserDTO | null> | undefined;

/** After the account changed in the browser (taste profile saved): what later readers get. */
export function rememberAccount(user: UserDTO): void {
  pending = Promise.resolve(user);
}

/**
 * The visitor's account as far as the browser is concerned. Public pages stay static: when
 * the `signed_in` hint cookie is present the account is fetched from /api/v1/me after
 * hydration. Only for deciding what to show; the server enforces the real rules.
 */
export function useAccount(): { user: UserDTO | null; problem: AccountProblem } {
  const hinted = useSignedIn();
  const [user, setUser] = useState<UserDTO | null | undefined>(undefined);
  useEffect(() => {
    if (!hinted) return;
    let live = true;
    pending ??= callApi("GET /api/v1/me").catch(() => null);
    void pending.then((u) => live && setUser(u));
    return () => {
      live = false;
    };
  }, [hinted]);

  if (!hinted) return { user: null, problem: "anon" };
  if (user === undefined) return { user: null, problem: "checking" };
  if (!user) return { user: null, problem: "anon" }; // stale hint: the session is gone
  return { user, problem: !user.email_verified ? "unverified" : !user.age_confirmed ? "age" : null };
}
