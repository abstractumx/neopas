/** Only same-site paths may be used as a post-login destination ("/events/x", never "//evil"). */
export function safeNext(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length > 500) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f]/.test(value)) return fallback;
  try {
    const url = new URL(value, "http://site.invalid");
    if (url.origin !== "http://site.invalid") return fallback;
    return url.pathname + url.search;
  } catch {
    return fallback;
  }
}

export function loginPath(next?: string): string {
  const target = safeNext(next, "");
  return target && target !== "/" ? `/login?next=${encodeURIComponent(target)}` : "/login";
}
