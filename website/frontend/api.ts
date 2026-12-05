// Browser-side client for the versioned JSON API. Never imports backend code.
import { m } from "./messages";
import { loginPath } from "@shared/next";
import { apiTarget, type ApiInput, type ApiMethod, type ApiResponse, type ApiRoute } from "@shared/contract";
import type { ApiError } from "@shared/types";

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Calls a back-end endpoint by its name in shared/contract.ts. The compiler checks that the
 * input is what the endpoint takes and types the result as what it returns.
 */
export function callApi<K extends ApiRoute>(route: K, ...args: object extends ApiInput<K> ? [input?: ApiInput<K>] : [input: ApiInput<K>]): Promise<ApiResponse<K>> {
  const input = (args[0] ?? {}) as { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown };
  const { method, path } = apiTarget(route, input.params, input.query);
  return requestJson<ApiResponse<K>>(method, path, input.body);
}

async function requestJson<T>(method: ApiMethod, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      cache: "no-store",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiClientError("offline", m.buy.offline, 0);
  }
  const payload = (await res.json().catch(() => null)) as (Partial<ApiError> & { data?: T }) | null;
  if (!res.ok) {
    throw new ApiClientError(payload?.error?.code ?? "unknown", payload?.error?.message ?? m.buy.genericError, res.status);
  }
  return (payload && "data" in payload ? payload.data : payload) as T;
}

/** Sends the visitor to sign in and back to the page they are on. */
export function goToLogin(): void {
  window.location.assign(loginPath(window.location.pathname + window.location.search));
}

/**
 * Checkout refusals that are fixed on another page (sign in, confirm age). Returns true when
 * the browser is being sent there.
 */
export function redirectForAccount(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) return false;
  if (err.code === "auth_required") {
    goToLogin();
    return true;
  }
  if (err.code === "account_age_unconfirmed") {
    const here = window.location.pathname + window.location.search;
    window.location.assign(`/account/complete?next=${encodeURIComponent(here)}`);
    return true;
  }
  return false;
}

/** Campaign tag from the page URL (?campaign= or ?utm_campaign=), read at click time. */
export function campaignFromUrl(): string | undefined {
  const p = new URLSearchParams(window.location.search);
  return p.get("campaign") || p.get("utm_campaign") || undefined;
}
