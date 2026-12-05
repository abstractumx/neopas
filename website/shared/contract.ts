// The contract between the front end and the back end: every endpoint the browser (and the
// iPhone app) may call, with the exact shape of what goes in and what comes back.
//
// Both sides are compiled against this file:
//   front end  frontend/api.ts   callApi("POST /api/v1/checkout", { body })   input and result typed here
//   back end   backend/http.ts   reply("POST /api/v1/checkout", data)         data must match `response`
// tests/contract.test.ts fails when a route exists that is not listed here, or the other way round.
import type {
  ApplePayOrderDTO, CheckoutDTO, CheckoutRequest, PaymentMethodsDTO, DiscoverDTO, EventDTO, FacetsDTO, MapRegion, MyOrderDTO, MyPassDTO, PassOfferDTO,
  PassEntryCodeDTO, PassCodeDTO, PassReservationRequest, PassReservationResultDTO, ProfileRequest, RecommendationsDTO, ScanResult, SessionDTO, UserDTO, VenueType,
  VoiceOrderDTO, VoiceOrderRequest,
} from "./types";

/** Query flags are sent as text: "true" / "1" or "false" / "0". */
type Flag = boolean | "true" | "false" | "1" | "0";
interface Page {
  /** 1-100, default 30. */
  limit?: number;
  /** `pagination.next_cursor` of the previous page. */
  cursor?: string;
}

export interface ApiContract {
  // Catalogue (public)
  "GET /api/v1/events": { query?: Page & { type?: VenueType; country?: string; city?: string; tonight?: Flag; pass?: Flag }; response: EventDTO[] };
  "GET /api/v1/events/{slug}": { params: { slug: string }; response: EventDTO };
  "GET /api/v1/filters": { response: FacetsDTO };
  /** Festivals whose early birds are announced or open: soonest opening first, at most 50. */
  "GET /api/v1/early-birds": { response: EventDTO[] };
  "GET /api/v1/discover": { query?: Page & { type?: VenueType; country?: string; region?: Exclude<MapRegion, "world"> }; response: DiscoverDTO[] };
  "GET /api/v1/passes": { response: PassOfferDTO };

  // Accounts. Since 2026-12-05 the only ways in are Sign in with Apple (app) and Apple or
  // Google (website); no e-mail is ever sent. The four e-mail + password routes are kept
  // because old app builds call them: they answer 410 `email_accounts_closed` (see `gone`).
  /** Closed: always 410 `email_accounts_closed`. Was e-mail + password sign-up. */
  "POST /api/v1/auth/signup": { body?: unknown; response: never };
  /** Closed: always 410 `email_accounts_closed`. Was the six-digit code from the confirmation e-mail. */
  "POST /api/v1/auth/verify-code": { body?: unknown; response: never };
  /** Closed: always 410 `email_accounts_closed`. Was "e-mail me a new code". */
  "POST /api/v1/auth/resend-code": { body?: unknown; response: never };
  /** Closed: always 410 `email_accounts_closed`. Was e-mail + password sign-in. */
  "POST /api/v1/auth/login": { body?: unknown; response: never };
  "POST /api/v1/auth/logout": { response: { status: "signed_out" } };
  /** Sign in with Apple from the iPhone app: Apple's identity token and the raw nonce the app generated. */
  "POST /api/v1/auth/apple": { body: { identity_token: string; nonce: string; name?: string }; response: SessionDTO };
  /**
   * Development only (404 `not_found` in production, nothing created): a brand-new account that
   * may buy at once (verified, legal age confirmed), signed in, for the app's automated UI tests.
   */
  "POST /api/v1/auth/dev": { body?: { name?: string }; response: SessionDTO };
  /** Confirms legal age (required to buy). `marketing_opt_in` is still accepted from old app builds and ignored. */
  "POST /api/v1/me/complete": { body: { age_confirmed: true; marketing_opt_in?: boolean }; response: UserDTO };
  "GET /api/v1/me": { response: UserDTO };
  "PATCH /api/v1/me": { body: { name: string }; response: UserDTO };
  "POST /api/v1/me/delete": { body: { confirm: true; apple_authorization_code?: string }; response: { status: "deleted"; apple_revoked: boolean } };
  "GET /api/v1/me/pass-code": { response: PassCodeDTO };
  /** Saves the optional taste profile. A field left out keeps what is stored. */
  "PUT /api/v1/me/profile": { body: ProfileRequest; response: UserDTO };
  /** Upcoming events that fit the caller's taste profile; empty while the profile is empty. */
  "GET /api/v1/me/recommendations": { response: RecommendationsDTO };

  // Buying (signed in, e-mail verified, legal age confirmed)
  "POST /api/v1/checkout": { body: CheckoutRequest; response: CheckoutDTO };
  /** Which ways of paying are switched on (the app shows the Apple Pay button only when it is). */
  "GET /api/v1/payments": { response: PaymentMethodsDTO };
  /** Starts an Apple Pay purchase in the app: holds the seats and returns what the Apple Pay sheet needs. */
  "POST /api/v1/checkout/apple-pay": { body: CheckoutRequest; response: ApplePayOrderDTO };
  "POST /api/v1/voice-order": { body: VoiceOrderRequest; response: VoiceOrderDTO };
  "GET /api/v1/me/tickets": { response: MyOrderDTO[] };

  // Early birds: the list of an event with early access. Being on it (or holding a pass) is what lets an account buy before the public sale.
  "POST /api/v1/events/{slug}/early-bird": { params: { slug: string }; response: { joined: true } };
  "DELETE /api/v1/events/{slug}/early-bird": { params: { slug: string }; response: { joined: false } };
  /** Slugs of the events whose early-bird list the caller is on. */
  "GET /api/v1/me/early-birds": { response: { events: string[] } };

  // Passes
  "POST /api/v1/passes/checkout": { body: { plan: string }; response: CheckoutDTO };
  "GET /api/v1/me/pass": { response: MyPassDTO | null };
  "POST /api/v1/events/{slug}/pass-reservation": { params: { slug: string }; body?: PassReservationRequest; response: PassReservationResultDTO };
  "DELETE /api/v1/events/{slug}/pass-reservation": { params: { slug: string }; response: { status: "cancelled"; event: string } };
  /** The live QR for the door: only on the day of the event, valid for under a minute. */
  "POST /api/v1/events/{slug}/pass-entry-code": { params: { slug: string }; response: PassEntryCodeDTO };

  // Door staff
  "POST /api/scan/login": { body: { pin: string }; response: { ok: true } };
  "POST /api/scan": { body: { code: string; event: string }; response: ScanResult };
}

export type ApiRoute = keyof ApiContract;
export type ApiResponse<K extends ApiRoute> = ApiContract[K]["response"];
/** What the caller passes: exactly the `params`, `query` and `body` the endpoint declares. */
export type ApiInput<K extends ApiRoute> = Omit<ApiContract[K], "response">;

/**
 * Who may call: "public" anyone; "session" a signed-in user; "buyer" a signed-in user with a
 * verified e-mail and legal age confirmed; "staff" the door PIN cookie.
 */
export type ApiAuth = "public" | "session" | "buyer" | "staff";

/** Error codes of closed routes. */
export type GoneCode = "email_accounts_closed";

export interface ApiRouteInfo {
  auth: ApiAuth;
  /** HTTP status of a successful answer; 410 for a closed route (see `gone`). */
  status: 200 | 201 | 202 | 410;
  /** "data": the answer is `{ "data": <response> }` (plus `pagination` when `paged`). "bare": the response itself. */
  envelope: "data" | "bare";
  /** The answer also carries `pagination: { next_cursor, has_more }`. */
  paged?: true;
  /**
   * Closed: the route is kept for old app builds and answers every request with 410 and this
   * error code (`{"error": {"code", "message"}}`). Never removed, never reused.
   */
  gone?: GoneCode;
}

export const API_ROUTES: { readonly [K in ApiRoute]: ApiRouteInfo } = {
  "GET /api/v1/events": { auth: "public", status: 200, envelope: "data", paged: true },
  "GET /api/v1/events/{slug}": { auth: "public", status: 200, envelope: "data" },
  "GET /api/v1/filters": { auth: "public", status: 200, envelope: "data" },
  "GET /api/v1/early-birds": { auth: "public", status: 200, envelope: "data" },
  "GET /api/v1/discover": { auth: "public", status: 200, envelope: "data", paged: true },
  "GET /api/v1/passes": { auth: "public", status: 200, envelope: "data" },
  "POST /api/v1/auth/signup": { auth: "public", status: 410, envelope: "data", gone: "email_accounts_closed" },
  "POST /api/v1/auth/verify-code": { auth: "public", status: 410, envelope: "data", gone: "email_accounts_closed" },
  "POST /api/v1/auth/resend-code": { auth: "public", status: 410, envelope: "data", gone: "email_accounts_closed" },
  "POST /api/v1/auth/login": { auth: "public", status: 410, envelope: "data", gone: "email_accounts_closed" },
  "POST /api/v1/auth/logout": { auth: "public", status: 200, envelope: "data" },
  "POST /api/v1/auth/apple": { auth: "public", status: 200, envelope: "data" },
  "POST /api/v1/auth/dev": { auth: "public", status: 201, envelope: "data" },
  "POST /api/v1/me/complete": { auth: "session", status: 200, envelope: "data" },
  "GET /api/v1/me": { auth: "session", status: 200, envelope: "data" },
  "PATCH /api/v1/me": { auth: "session", status: 200, envelope: "data" },
  "POST /api/v1/me/delete": { auth: "session", status: 200, envelope: "data" },
  "GET /api/v1/me/pass-code": { auth: "buyer", status: 200, envelope: "data" },
  "PUT /api/v1/me/profile": { auth: "session", status: 200, envelope: "data" },
  "GET /api/v1/me/recommendations": { auth: "session", status: 200, envelope: "data" },
  "POST /api/v1/checkout": { auth: "buyer", status: 201, envelope: "data" },
  "GET /api/v1/payments": { auth: "public", status: 200, envelope: "data" },
  "POST /api/v1/checkout/apple-pay": { auth: "buyer", status: 201, envelope: "data" },
  "POST /api/v1/voice-order": { auth: "public", status: 200, envelope: "data" },
  "GET /api/v1/me/tickets": { auth: "session", status: 200, envelope: "data" },
  "POST /api/v1/events/{slug}/early-bird": { auth: "buyer", status: 200, envelope: "data" },
  "DELETE /api/v1/events/{slug}/early-bird": { auth: "session", status: 200, envelope: "data" },
  "GET /api/v1/me/early-birds": { auth: "buyer", status: 200, envelope: "data" },
  "POST /api/v1/passes/checkout": { auth: "buyer", status: 201, envelope: "data" },
  "GET /api/v1/me/pass": { auth: "session", status: 200, envelope: "data" },
  "POST /api/v1/events/{slug}/pass-reservation": { auth: "buyer", status: 201, envelope: "data" },
  "DELETE /api/v1/events/{slug}/pass-reservation": { auth: "session", status: 200, envelope: "data" },
  "POST /api/v1/events/{slug}/pass-entry-code": { auth: "buyer", status: 200, envelope: "data" },
  "POST /api/scan/login": { auth: "public", status: 200, envelope: "bare" },
  "POST /api/scan": { auth: "staff", status: 200, envelope: "bare" },
};

export interface Pagination {
  next_cursor: string | null;
  has_more: boolean;
}

export type ApiMethod = "GET" | "POST" | "PUT" | "DELETE";

/** "POST /api/v1/events/{slug}/pass-reservation" + { slug: "x" } -> method and URL path. */
export function apiTarget(route: ApiRoute, params?: Record<string, string>, query?: Record<string, unknown>): { method: ApiMethod; path: string } {
  const [method, template] = route.split(" ") as [ApiMethod, string];
  let path = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params?.[name];
    if (!value) throw new Error(`${route}: missing '${name}'`);
    return encodeURIComponent(value);
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  if ([...search].length) path += `?${search}`;
  return { method, path };
}

/**
 * HTML forms. They post without JavaScript and always answer with a redirect (303), so the
 * contract is the address and the field names. `checkbox` fields are sent only when ticked.
 * Every form may also send `next`: the page to return to afterwards.
 */
export const FORM_ROUTES = {
  "/api/auth/logout": { auth: "session", fields: [], checkboxes: [] },
  "/api/account/complete": { auth: "session", fields: [], checkboxes: ["age_confirmed"] },
  "/api/account/profile": { auth: "session", fields: ["name"], checkboxes: [] },
  "/api/account/delete": { auth: "session", fields: [], checkboxes: ["confirm"] },
  "/api/account/pass-cancel": { auth: "session", fields: ["event"], checkboxes: [] },
  // The owner's Development page (website only, never for the app): its passphrase form and its
  // sign-out. Anyone may post; only OWNER_PASSPHRASE opens the page.
  "/api/development/login": { auth: "public", fields: ["passphrase"], checkboxes: [] },
  "/api/development/logout": { auth: "public", fields: [], checkboxes: [] },
} as const satisfies Record<string, { auth: ApiAuth; fields: readonly string[]; checkboxes: readonly string[] }>;

/**
 * Routes that are not called by our own pages' code: other systems call them, or they are
 * kept for old links. Listed so that no route exists without being accounted for.
 */
export const OTHER_ROUTES: Record<string, string> = {
  "/api/auth/oauth/[provider]": "Starts Google or Apple sign-in (a link, redirects to the provider).",
  "/api/auth/oauth/[provider]/callback": "Where Google or Apple send the person back.",
  "/api/stripe/webhook": "Called by Stripe when a payment completes or expires.",
  "/api/admin/sync": "Called by the agency tools to publish venues, events, passes and Discover listings.",
  "/api/admin/passes/summary": "Called by the agency tools for the pass report.",
  "/api/admin/media": "Called by the agency tools to upload a venue photo or event picture before publishing.",
  "/api/admin/devboard": "Called by the agency tools to publish the development snapshot shown on the owner's /development page.",
  "/media/[file]": "A stored poster picture (venue photo or event picture), served by the site itself.",
  "/api/unsubscribe": "Form on the /unsubscribe page, reached from a link in an e-mail sent before e-mail stopped.",
  "/api/events": "Older address of the event list; use /api/v1/events.",
  "/api/checkout": "Older address of checkout; use /api/v1/checkout.",
  "/api/voice-order": "Older address of voice ordering; use /api/v1/voice-order.",
};
