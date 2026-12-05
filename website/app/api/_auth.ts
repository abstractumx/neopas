// Glue for the account routes: real dependencies for the auth services, and a wrapper for
// plain HTML form posts (no client JavaScript: every outcome is a 303 redirect).
import { getDb, type Db } from "@backend/db";
import { siteUrl } from "@backend/env";
import { AppError } from "@backend/errors";
import { clientIp, origin } from "@backend/http";
import { optOutIfConfigured, upsertOptedInContact } from "@backend/integrations/hubspot";
import { sendAccountEmail } from "@backend/integrations/resend";
import type { AuthDeps, RequestContext } from "@backend/services/auth";
import { assertSameOrigin, caller, type Caller } from "@backend/session-http";
import type { UserDTO } from "@shared/types";
import { loginPath, safeNext } from "@shared/next";

export function authDeps(req: Request): AuthDeps {
  return {
    sendEmail: sendAccountEmail,
    siteUrl: siteUrl(origin(req)),
    crm: { upsertOptIn: upsertOptedInContact, setOptOut: optOutIfConfigured },
  };
}

export const requestContext = (req: Request): RequestContext => ({ ip: clientIp(req) });

/** 303 to a path on this site (relative Location: correct behind any proxy). */
export function seeOther(path: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: safeNext(path), "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export interface FormCall {
  req: Request;
  db: Db;
  /** Trimmed string value of a field ("" if absent). */
  field(name: string, max?: number): string;
  checked(name: string): boolean;
  next: string;
  who: Caller;
}

/**
 * Wraps a form-post handler: same-origin check (CSRF), body parsing, and failures turned
 * into a redirect back to the form with `?error=<code>`. Messages live in the frontend.
 */
export function formRoute(
  handler: (call: FormCall) => Promise<Response>,
  onError: (code: string, call: Pick<FormCall, "field" | "next">) => string,
) {
  return async (req: Request): Promise<Response> => {
    let field: FormCall["field"] = () => "";
    let next = "/";
    try {
      assertSameOrigin(req);
      const form = await req.formData();
      field = (name, max = 500) => {
        const v = form.get(name);
        return typeof v === "string" ? v.slice(0, max) : "";
      };
      next = safeNext(field("next"));
      const db = await getDb();
      return await handler({ req, db, field, checked: (name) => form.get(name) === "on", next, who: await caller(req, db) });
    } catch (err) {
      if (!(err instanceof AppError)) console.error("[auth] form post failed:", err);
      const code = err instanceof AppError ? err.code : "internal_error";
      return seeOther(onError(code, { field, next }));
    }
  };
}

/** Inside a formRoute handler: the signed-in user, or a redirect to /login via the error path. */
export function mustBeSignedIn(who: Caller): UserDTO {
  if (!who.user) throw new AppError(401, "auth_required", "Sign in to continue.");
  return who.user;
}

export const toLogin = (next?: string) => loginPath(next);

/**
 * Where a just-confirmed account goes: straight to `dest`, or first through the optional
 * "Your taste" step (one screen, skippable) when it has not been seen yet.
 */
export function viaTasteStep(user: UserDTO, dest: string): string {
  return user.profile.completed ? dest : withQuery("/account/taste", { next: dest });
}
