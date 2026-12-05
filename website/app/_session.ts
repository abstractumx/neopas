// The signed-in user for server-rendered pages. Reading cookies makes a page dynamic, so
// only the account pages use this; public pages stay static (see AccountLink for the header).
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@backend/db";
import { getSessionUser } from "@backend/services/auth";
import { sessionCookieName } from "@backend/session-http";
import { loginPath } from "@shared/next";
import type { UserDTO } from "@shared/types";

export async function currentUser(): Promise<UserDTO | null> {
  const token = (await cookies()).get(sessionCookieName())?.value;
  return token ? getSessionUser(await getDb(), token) : null;
}

export async function requirePageUser(returnTo: string): Promise<UserDTO> {
  const user = await currentUser();
  if (!user) redirect(loginPath(returnTo));
  return user;
}

export type Query = Record<string, string | string[] | undefined>;
export const one = (q: Query, key: string): string => (typeof q[key] === "string" ? (q[key] as string) : "");
