// The signed-in user for server-rendered pages. Reading cookies makes a page dynamic, so
// only the account pages use this; public pages stay static (see AccountLink for the header).
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@backend/db";
import { getSessionUser } from "@backend/services/auth";
import { openPendingCookie, PENDING_COOKIE, sessionCookieName, type PendingSignupCookie } from "@backend/session-http";
import { loginPath } from "@shared/next";
import type { UserDTO } from "@shared/types";

export async function currentUser(): Promise<UserDTO | null> {
  const token = (await cookies()).get(sessionCookieName())?.value;
  return token ? getSessionUser(await getDb(), token) : null;
}

/** The account this browser signed up as and has not confirmed yet, if any. */
export async function pendingSignup(): Promise<PendingSignupCookie | null> {
  return openPendingCookie((await cookies()).get(PENDING_COOKIE)?.value);
}

export async function requirePageUser(returnTo: string): Promise<UserDTO> {
  const user = await currentUser();
  if (!user) redirect(loginPath(returnTo));
  return user;
}

export type Query = Record<string, string | string[] | undefined>;
export const one = (q: Query, key: string): string => (typeof q[key] === "string" ? (q[key] as string) : "");
