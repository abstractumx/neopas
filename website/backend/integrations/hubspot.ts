import { env } from "../env";
import { AppError, notConfigured } from "../errors";

const BASE = "https://api.hubapi.com/crm/objects/2026-09/contacts";

async function call(path: string, method: string, token: string, body: unknown): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    console.error(`[hubspot] ${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    throw new AppError(502, "crm_error", "We could not record your request right now. Please try again later.");
  }
  return res.json();
}

/** Creates or updates the contact as opted in (agency_opt_in / agency_age_confirmed = "true"). */
export async function upsertOptedInContact(contact: { email: string; name: string }): Promise<void> {
  const token = env("HUBSPOT_ACCESS_TOKEN");
  if (!token) {
    console.warn("[hubspot] HUBSPOT_ACCESS_TOKEN is not set: contact not synced.");
    return;
  }
  const [firstname, ...rest] = contact.name.trim().split(/\s+/);
  const properties: Record<string, string> = { agency_opt_in: "true", agency_age_confirmed: "true" };
  if (firstname) properties.firstname = firstname;
  if (rest.length) properties.lastname = rest.join(" ");
  const found = await call("/search", "POST", token, {
    filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: contact.email }] }],
    properties: ["email"],
    limit: 1,
  });
  const id = found.results?.[0]?.id;
  if (id) await call(`/${encodeURIComponent(String(id))}`, "PATCH", token, { properties });
  else await call("", "POST", token, { properties: { email: contact.email, ...properties } });
}

/** Like setAgencyOptOut, but a missing token is a quiet no-op (account flows must not fail on it). */
export async function optOutIfConfigured(email: string): Promise<void> {
  if (!env("HUBSPOT_ACCESS_TOKEN")) {
    console.warn("[hubspot] HUBSPOT_ACCESS_TOKEN is not set: opt-out not synced.");
    return;
  }
  await setAgencyOptOut(email);
}

/** Sets agency_opt_in="false" on every contact with this e-mail. Returns false if there is none. */
export async function setAgencyOptOut(email: string): Promise<boolean> {
  const token = env("HUBSPOT_ACCESS_TOKEN");
  if (!token) throw notConfigured("HUBSPOT_ACCESS_TOKEN", "Unsubscribe");
  const found = await call("/search", "POST", token, {
    filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: email }] }],
    properties: ["email", "agency_opt_in"],
    limit: 10,
  });
  const ids: string[] = (found.results ?? []).map((r: { id: string }) => String(r.id));
  for (const id of ids) {
    await call(`/${encodeURIComponent(id)}`, "PATCH", token, { properties: { agency_opt_in: "false" } });
  }
  return ids.length > 0;
}
