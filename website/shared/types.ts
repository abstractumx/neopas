// The data shapes exchanged between back end and front end (and the future iOS app, which
// mirrors them as Codable structs). Which endpoint uses which shape: shared/contract.ts.

export type VenueType = "club" | "festival";

export interface Money {
  /** Integer minor units (cents for EUR, whole units for JPY). */
  amount: number;
  /** ISO-4217, lowercase. */
  currency: string;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface VenueDTO {
  slug: string;
  name: string;
  type: VenueType;
  city: string;
  /** ISO-3166 alpha-2, uppercase; "" if unknown. */
  country: string;
  address: string;
  genres: string;
  /** IANA timezone. */
  timezone: string;
  /** WGS84 decimal degrees; null when the venue has no coordinates yet. */
  location: GeoPoint | null;
  /** The venue takes part in the pass programme. */
  pass_accepted: boolean;
  /** The venue's photo, a path on this site (/media/...); null when the venue supplied none. */
  image_url: string | null;
}

export interface TicketTypeDTO {
  id: string;
  name: string;
  price: Money;
  capacity: number;
  /** capacity - sold - seats held by checkouts in progress, never below 0. */
  remaining: number;
  /** Sold during the event's early-access window (to the early-bird list and pass holders). */
  early_bird: boolean;
  /**
   * Whether the sale phase lets someone eligible buy this type right now: false for every type
   * while early access is "upcoming", true only for early-bird types while it is "early", true
   * otherwise. Says nothing about seats: check `remaining` too.
   */
  on_sale: boolean;
}

/** Where an event with early access stands. Events without early access have no phase. */
export type SalePhase = "upcoming" | "early" | "public";

/** Early birds: a window before the public sale in which the early-bird ticket types are sold to the event's list. */
export interface EarlyAccessDTO {
  /** ISO-8601 instant from which people on the early-bird list (and pass holders) can buy. */
  opens_at: string;
  /** ISO-8601 instant from which everyone can buy every ticket type. */
  public_sale_at: string;
  /** As of the moment the answer was produced (public answers are cached for about half a minute). */
  phase: SalePhase;
}

/**
 * Who goes, as information only: never a condition for buying. "organiser": what the organiser
 * states. "buyers": the most common answers among enough buyers who filled in their taste
 * profile; only ever an aggregate, never a count or anything about one person.
 */
export interface AudienceDTO {
  source: "organiser" | "buyers";
  /** "25-35" as the organiser wrote it, or the most common age group of the buyers ("25-34", "45+"); null if unknown. */
  age: string | null;
  /** The buyers' two most common genres; always empty for "organiser". */
  genres: string[];
  /** A few words from the organiser; always null for "buyers". */
  style: string | null;
}

export interface EventDTO {
  slug: string;
  title: string;
  description: string;
  lineup: string;
  /** First (or only) day, YYYY-MM-DD, venue-local. */
  date: string;
  /** Last day of a multi-day event, or null for a single night. */
  end_date: string | null;
  /** Doors time HH:MM venue-local, or null. */
  doors: string | null;
  /** ISO-8601 with UTC offset; null when doors is unknown. */
  starts_at: string | null;
  min_age: number;
  /** True while the event is running "tonight" in the venue's timezone. */
  tonight: boolean;
  /** True once the event is over; tickets can no longer be bought. */
  past: boolean;
  /** False when the venue cannot receive payments yet (checkout would refuse). */
  on_sale: boolean;
  currency: string;
  url: string;
  venue: VenueDTO;
  ticket_types: TicketTypeDTO[];
  /** Entry with a pass: whether this event takes pass reservations and how many are left. */
  pass: { accepted: boolean; seats_remaining: number };
  /** Early birds; null when the event has no early access (everything is on sale as usual). */
  early_access: EarlyAccessDTO | null;
  /** The crowd, for information; null when nothing is known. The same for every caller. */
  audience: AudienceDTO | null;
  /**
   * Background of the event's mini poster, a path on this site (/media/...): the event's own
   * picture, else the venue's photo; null when there is neither (the poster is drawn without one).
   */
  image_url: string | null;
  /** https://soundcloud.com/<artist>/<track>: a track by the night's main artist; null if none. */
  soundcloud_url: string | null;
}

export interface EventFilters {
  type?: VenueType;
  country?: string;
  city?: string;
  tonight?: boolean;
  /** Only events that take pass reservations. */
  pass?: boolean;
}

export interface EventListDTO {
  events: EventDTO[];
  next_cursor: string | null;
}

export interface FacetsDTO {
  types: VenueType[];
  countries: { country: string; cities: string[] }[];
  /** True when at least one upcoming event takes pass reservations (the pass filter is worth showing). */
  pass: boolean;
  /** Every genre in the catalogue, lowercase: the choices a taste profile accepts. */
  genres: string[];
  /** Every city in the catalogue, as the catalogue spells it: the choices a taste profile accepts. */
  cities: string[];
}

export interface CheckoutRequest {
  event: string;
  ticket_type: string;
  quantity: number;
  campaign?: string;
  /** Only needed for events whose minimum age is above 18; the account covers 18+. */
  age_confirmed?: boolean;
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  email_verified: boolean;
  /** The person confirmed being of legal age (18+). Required to buy. */
  age_confirmed: boolean;
  /** Recorded consent from before marketing e-mail stopped (2026-12-05); nothing sets it any more. */
  marketing_opt_in: boolean;
  /** True only for an account made with e-mail + password before that closed; a password no longer signs anyone in. */
  has_password: boolean;
  created_at: string;
  /** The optional taste answers. Used for suggestions and, added up with other buyers', for an event's `audience`. */
  profile: ProfileDTO;
}

export type AgeGroup = "18-24" | "25-34" | "35-44" | "45+";

/** Everything in it is optional: an empty profile is a valid one. */
export interface ProfileDTO {
  /** Lowercase, each one of `GET /api/v1/filters` `genres`. */
  genres: string[];
  age_group: AgeGroup | null;
  /** The kinds of night the person goes to. */
  night_types: VenueType[];
  /** Each one of `GET /api/v1/filters` `cities`, spelled as there. */
  cities: string[];
  /** True once the profile has been saved at least once (even empty): the "Your taste" step was answered or skipped. */
  completed: boolean;
}

/** Body of `PUT /api/v1/me/profile`. A field left out keeps what is stored; `[]` / `null` clears it. */
export interface ProfileRequest {
  genres?: string[];
  age_group?: AgeGroup | null;
  night_types?: VenueType[];
  cities?: string[];
}

export type RecommendationReason = "genre" | "city" | "night_type" | "age";

/** Upcoming events that fit the caller's taste profile, best match first. */
export interface RecommendationsDTO {
  events: { slug: string; reasons: RecommendationReason[] }[];
}

export interface SessionDTO {
  /** Opaque bearer token; send as `Authorization: Bearer <token>`. */
  token: string;
  expires_at: string;
  user: UserDTO;
}

/** A pass holder's entry code for one event: works for `valid_seconds`, then ask for a new one. */
export interface PassEntryCodeDTO {
  /** What the QR encodes. Draw it yourself or use `qr_svg`. Never store or forward it. */
  code: string;
  expires_at: string;
  valid_seconds: number;
  qr_svg: string;
}

/**
 * The account's own live entry QR (GET /api/v1/me/pass-code): shown at the door, it lets the
 * scanner find the holder's pass and their reservation for that night. Works for `valid_seconds`.
 */
export interface PassCodeDTO {
  /** What the QR encodes. Draw it yourself or use `qr_svg`. Never store or forward it. */
  code: string;
  expires_at: string;
  valid_seconds: number;
  qr_svg: string;
  /** The holder's active pass, or null: the code works either way, the door says what it finds. */
  pass: { name: string; lifetime: boolean; valid_until: string } | null;
}

export interface MyTicketDTO {
  code: string;
  /**
   * True for an entry reserved with a pass: it has no fixed QR. The door only accepts the
   * live code from `POST /api/v1/events/{slug}/pass-entry-code`, shown from the app or the site.
   */
  pass_entry: boolean;
  status: "valid" | "used";
  used_at: string | null;
  /** Present only where the server renders the QR (web); API clients draw it from `code`. */
  qr_svg?: string;
}

export interface MyOrderDTO {
  order_id: string;
  /**
   * The Stripe id the order came from: the Checkout Session (`cs_…`, the `session_id` of
   * POST /api/v1/checkout) or, for Apple Pay, the PaymentIntent (`pi_…`, the `payment_intent`
   * of POST /api/v1/checkout/apple-pay). Lets the app find the new tickets right after paying.
   * null for a pass reservation, which is not a payment.
   */
  payment_ref: string | null;
  created_at: string;
  quantity: number;
  amount: Money;
  ticket_name: string;
  event: { slug: string; title: string; date: string; end_date: string | null; doors: string | null; venue: string; city: string; past: boolean };
  tickets: MyTicketDTO[];
}

export interface PassPlanDTO {
  id: string;
  name: string;
  /** For a lifetime plan a formality (1200): show `lifetime` instead. */
  months: number;
  /** Never expires. */
  lifetime: boolean;
  /** null = not priced yet. */
  price: Money | null;
  events_per_month: number;
  purchasable: boolean;
}

export interface PassOfferDTO {
  /** True when at least one plan can be bought right now. */
  enabled: boolean;
  plans: PassPlanDTO[];
  coverage: { venues: number; upcoming_events: number };
  /** A reservation can be cancelled until this many hours before doors. */
  cancel_hours: number;
}

export interface PassReservationDTO {
  id: string;
  event: { slug: string; title: string; date: string; doors: string | null; venue: string; city: string };
  /** The calendar month (YYYY-MM, venue time) whose cap this reservation counts toward. */
  month: string;
  ticket_code: string;
  status: "upcoming" | "used" | "past";
  cancellable: boolean;
  /** Last moment to cancel, ISO-8601; null when it can no longer be cancelled. */
  cancel_until: string | null;
}

export interface MyPassDTO {
  id: string;
  /** `lifetime`: the pass never expires (valid_until is then a century away: do not show it). */
  plan: { id: string; name: string; months: number; lifetime: boolean };
  valid_from: string;
  valid_until: string;
  events_per_month: number;
  price: Money;
  /** One entry per calendar month the pass covers (and any month with a reservation). */
  usage: { month: string; used: number; remaining: number }[];
  reservations: PassReservationDTO[];
}

export interface PassReservationRequest {
  /** Only needed for events whose minimum age is above 18. */
  age_confirmed?: boolean;
}

/** Answer to a pass reservation. */
export interface PassReservationResultDTO {
  id: string;
  event: string;
  ticket_code: string;
  /** YYYY-MM whose cap this counts toward. */
  month: string;
  used_this_month: number;
  events_per_month: number;
}

export type OAuthProvider = "google" | "apple";

export interface CheckoutDTO {
  url: string;
  session_id: string;
  /** ISO-8601 instant when the reserved seats are released. */
  expires_at: string;
}

/** What the app needs to show the Apple Pay sheet and let Stripe take the payment. */
export interface ApplePayOrderDTO {
  payment_intent: string;
  /** Stripe PaymentIntent client secret: lets the app confirm this one payment, nothing else. */
  client_secret: string;
  amount: Money;
  /** The line shown on the Apple Pay sheet. */
  label: string;
  merchant_id: string;
  /** ISO-3166 alpha-2 country of the Stripe account. */
  merchant_country: string;
  publishable_key: string;
  /** The seats are held until then. */
  expires_at: string;
}

/** Which ways of paying this server can take right now. */
export interface PaymentMethodsDTO {
  /** The hosted Stripe page (cards, and wallets where Stripe offers them). */
  checkout_page: boolean;
  /** Apple Pay inside the iPhone app; null when it is not set up. */
  apple_pay: { merchant_id: string; merchant_country: string; publishable_key: string } | null;
}

export interface VoiceTurn {
  role: "user" | "assistant";
  content: string;
}

export interface VoiceOrderRequest {
  transcript: string;
  history?: VoiceTurn[];
  timezone?: string;
}

export type VoiceOrderDTO =
  | {
      status: "match";
      event: string;
      ticket_type: string;
      quantity: number;
      summary: string;
      details: {
        title: string;
        venue: string;
        date: string;
        ticket_name: string;
        unit_price: Money;
        total: Money;
        min_age: number;
      };
    }
  | { status: "clarify"; question: string }
  | { status: "none"; message: string };

/** An event this site does not sell: information and a link to the official site, nothing else. */
export interface DiscoverDTO {
  slug: string;
  name: string;
  type: VenueType;
  city: string;
  country: string;
  location: GeoPoint | null;
  genres: string;
  date: string;
  end_date: string | null;
  /** Absolute https URL of the organiser's own site. Open it in the browser; never treat it as trusted. */
  official_url: string;
  /** YYYY-MM-DD the listing was last checked, or null. */
  verified_on: string | null;
  url: string;
}

/** A venue with at least one upcoming event, as shown on the map and in the list below it. */
export interface MapVenueDTO {
  /** "sale": a venue whose events are sold here. "discover": an information-only listing. */
  kind: "sale" | "discover";
  slug: string;
  name: string;
  type: VenueType;
  city: string;
  country: string;
  location: GeoPoint | null;
  pass_accepted: boolean;
  /** Number of upcoming events. */
  upcoming: number;
  /** True when one of them is on tonight (venue time). */
  tonight: boolean;
  /** The event page when there is exactly one upcoming event, otherwise the filtered listing. */
  href: string;
}

export type MapRegion = "world" | "europe" | "americas" | "africa-middle-east" | "asia-pacific";

export interface MapMarker {
  venue: MapVenueDTO;
  x: number;
  y: number;
  r: number;
  /** Which side the hover label opens to, so it stays inside the map. */
  labelAnchor: "start" | "end";
}

/** Everything the SVG needs, already projected: the component does no geometry. */
export interface MapModel {
  region: MapRegion;
  viewBox: { x: number; y: number; width: number; height: number };
  /** viewBox units per CSS pixel at the reference width; sizes markers and labels. */
  unit: number;
  landPath: string;
  markers: MapMarker[];
}

export interface ApiError {
  error: { code: string; message: string };
}

export type ScanResult =
  | { result: "valid"; used_at: string; ticket_type: string; /** True for an entry with a pass. */ pass?: boolean }
  | { result: "already_used"; used_at: string }
  /** A pass entry shown as a fixed code or picture: the holder must open the live code. */
  | { result: "live_code_required" }
  /** A live pass code that is too old (a screenshot, or a screen left open offline). */
  | { result: "expired_code" }
  | { result: "wrong_event"; ticket_event: string }
  /** A personal pass QR whose owner has no valid pass. */
  | { result: "no_pass" }
  /** A personal pass QR: the pass is valid, but there is no reservation for this event. */
  | { result: "no_reservation" }
  | { result: "unknown" };

// ---------- The owner's Development page ----------
// Website only: no /api/v1 route carries these shapes and the iPhone app does not mirror them.
// The agency tools build one snapshot from the repository and publish it with
// POST /api/admin/devboard; only /development, behind the owner's passphrase, shows it.

export type DevHorizon = "now" | "next" | "later";
export type DevRoadmapStatus = "not_started" | "in_progress" | "blocked" | "done";
export type DevSize = "S" | "M" | "L";
export type DevSeverity = "high" | "medium" | "low";

/** Something only the owner can do. `links`: only entries starting with https:// become links. */
export interface DevWaitingItem { id: string; title: string; how?: string; links?: string[]; blocks?: string[]; since?: string }
export interface DevNextItem { id: string; title: string; why?: string; area?: string; who?: string }
export interface DevProgressItem { id: string; title: string; area?: string; who?: string; since?: string }
export interface DevRoadmapItem {
  id: string;
  title: string;
  area: string;
  horizon: DevHorizon;
  status: DevRoadmapStatus;
  size?: DevSize;
  /** Ids of the roadmap items this one waits for. */
  depends_on?: string[];
  note?: string;
}
export interface DevRelease { product: string; version: string; status: string; date?: string; notes?: string[] }
export interface DevMilestone { id: string; title: string; status: string; exit?: string; done?: number; total?: number }
export interface DevSprint { id: string; title: string; date: string; commits: number; added?: number; removed?: number; areas?: string[] }
export interface DevIssue { id: string; title: string; severity: DevSeverity; area?: string; status: "open" | "closed"; note?: string }
export interface DevDecision { date: string; decision: string }
export interface DevComponent { id: string; name: string; what: string; tech?: string; where?: string; talks_to?: string[] }
export interface DevFlow { title: string; steps: string[] }
export interface DevAgent { name: string; group: string; does: string }

/**
 * The snapshot the tools publish. Only `generated_at` is required; a section that is missing is
 * simply not shown, and fields not listed here are ignored. Every string in it was written by an
 * agent: it is shown as plain text, never as HTML.
 */
export interface DevBoardSnapshot {
  /** ISO-8601 instant the tool built the snapshot. */
  generated_at: string;
  commit?: string;
  branch?: string;
  /** Small figures for the header, label -> value. */
  totals?: Record<string, number | string>;
  status?: { stage: string; summary: string; updated: string };
  waiting_on_owner?: DevWaitingItem[];
  next_up?: DevNextItem[];
  in_progress?: DevProgressItem[];
  roadmap?: DevRoadmapItem[];
  releases?: DevRelease[];
  milestones?: DevMilestone[];
  sprints?: DevSprint[];
  issues?: DevIssue[];
  decisions?: DevDecision[];
  system?: { components?: DevComponent[]; flows?: DevFlow[] };
  agents?: DevAgent[];
}

/** What /development renders: the stored snapshot, checked against the shape above and put in display order. */
export interface DevBoardDTO {
  snapshot: DevBoardSnapshot;
  /** ISO-8601 instant the site stored it. */
  published_at: string;
  /** Entries of the stored snapshot that do not have the agreed shape, and are therefore not shown. */
  skipped: number;
}
