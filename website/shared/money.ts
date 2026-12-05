// Money is always an integer amount of minor units plus an ISO-4217 code (lowercase).

const ZERO_DECIMAL = new Set([
  "bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf",
]);
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

export function isCurrencyCode(v: unknown): v is string {
  return typeof v === "string" && /^[a-z]{3}$/.test(v);
}

export function currencyExponent(currency: string): number {
  if (ZERO_DECIMAL.has(currency)) return 0;
  if (THREE_DECIMAL.has(currency)) return 3;
  return 2;
}

/** Decimal major units (15, 15.5) -> integer minor units. Returns null if not representable. */
export function toMinorUnits(price: unknown, currency: string): number | null {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
  const scaled = price * 10 ** currencyExponent(currency);
  const minor = Math.round(scaled);
  if (Math.abs(scaled - minor) > 1e-6 || minor <= 0 || minor > 2_000_000_000) return null;
  return minor;
}

export function formatMoney(amount: number, currency: string, locale = "en"): string {
  const exp = currencyExponent(currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: amount % 10 ** exp === 0 ? 0 : exp,
      maximumFractionDigits: exp,
    }).format(amount / 10 ** exp);
  } catch {
    return `${(amount / 10 ** exp).toFixed(exp)} ${currency.toUpperCase()}`;
  }
}
