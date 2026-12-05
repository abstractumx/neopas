import { AppError, badRequest } from "./errors";
import { API_ROUTES, type ApiResponse, type ApiRoute, type Pagination } from "@shared/contract";
import type { ApiError } from "@shared/types";

/** Shared-cache policy for public GET endpoints: fresh 30 s at the CDN, stale up to 2 min. */
export const PUBLIC_CACHE = "public, max-age=0, s-maxage=30, stale-while-revalidate=120";
const NO_STORE = "no-store";

export function json(body: unknown, init: { status?: number; cache?: string; headers?: Record<string, string> } = {}) {
  return Response.json(body, {
    status: init.status ?? 200,
    headers: { "Cache-Control": init.cache ?? NO_STORE, ...init.headers },
  });
}

/**
 * The successful answer of a contract endpoint. `data` must have the shape shared/contract.ts
 * declares for that route; status and envelope come from the contract too.
 */
export function reply<K extends ApiRoute>(routeKey: K, data: ApiResponse<K>, init: { cache?: string; nextCursor?: string | null } = {}): Response {
  const info = API_ROUTES[routeKey];
  let body: unknown = data;
  if (info.envelope === "data") {
    const nextCursor = init.nextCursor ?? null;
    const pagination: Pagination = { next_cursor: nextCursor, has_more: nextCursor !== null };
    body = info.paged ? { data, pagination } : { data };
  }
  return json(body, { status: info.status, cache: init.cache });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    const body: ApiError = { error: { code: err.code, message: err.message } };
    return json(body, { status: err.status });
  }
  console.error("[api] unhandled error:", err);
  const body: ApiError = { error: { code: "internal_error", message: "Something went wrong on our side." } };
  return json(body, { status: 500 });
}

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Wraps a route handler so every failure becomes `{error:{code,message}}`. */
export function route<C = unknown>(fn: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await fn(req, ctx);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new AppError(413, "payload_too_large", "Request body is too large.");
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) throw new AppError(413, "payload_too_large", "Request body is too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest("Request body must be valid JSON.", "invalid_json");
  }
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim().slice(0, 64) || "unknown";
}

export function origin(req: Request): string {
  return new URL(req.url).origin;
}
