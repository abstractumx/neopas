# JSON API

Base URL: the site origin. Versioned, stable routes live under `/api/v1/`. They are what the
web UI calls and what a native app should call. JSON in, JSON out, UTF-8.

The machine-checked version of this page is `shared/contract.ts` (endpoints) with
`shared/types.ts` (data shapes); when the two disagree, the code is right.

## Conventions

- **Success**: `{"data": ...}`; lists add `"pagination": {"next_cursor": string|null, "has_more": boolean}`.
- **Error**: any non-2xx status with `{"error": {"code": string, "message": string}}`.
  `code` is stable and meant for programs; `message` is English text that can be shown.
- **Dates**: calendar days are `YYYY-MM-DD` in the venue's timezone; instants are ISO-8601
  with an offset (`2027-01-30T23:00:00+01:00`) or `Z`.
- **Money**: `{"amount": integer minor units, "currency": "eur"}` (ISO-4217, lowercase).
  JPY amounts are whole yen.
- **Caching**: `GET` responses carry `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=120`,
  so `remaining` can lag by about half a minute. Checkout always re-checks.
- **Rate limits**: per IP, HTTP 429 with code `rate_limited` (checkout 30 / 10 min,
  voice-order 20 / 10 min; Sign in with Apple has its own, see Accounts).
- **Authentication**: public `GET` routes need none. Routes marked *session* take
  `Authorization: Bearer <token>` from `POST /api/v1/auth/apple` (in development also
  `POST /api/v1/auth/dev`). (The website uses the same
  sessions through an `httpOnly` cookie; cookie-authenticated writes must be same-origin.)
  Without a valid session they answer `401 auth_required`. If the site runs with
  `REQUIRE_LOGIN_TO_BROWSE=true`, every route except `/api/v1/auth/*` does.

Common error codes: `invalid_request` (400), `invalid_json` (400), `payload_too_large` (413),
`rate_limited` (429), `auth_required` (401), `not_configured` (503, a server key is missing), `internal_error` (500).
A closed route answers `410` with its own code (`email_accounts_closed`, see Accounts) and is
never removed, so an old app build always gets a clear answer.

The site sends **no e-mail of any kind** (no confirmation codes, tickets, resets or
marketing). The ticket is the QR code: on the order page after Stripe Checkout, under My
tickets on the website and in the app (`GET /api/v1/me/tickets`).

## Types

```ts
type Money = { amount: number; currency: string };

type Venue = {
  slug: string; name: string;
  type: "club" | "festival";
  city: string;
  country: string;        // ISO-3166 alpha-2, "" if unknown
  address: string; genres: string;
  timezone: string;       // IANA
  location: { latitude: number; longitude: number } | null;  // WGS84 degrees; null = not placed yet
  pass_accepted: boolean; // false while passes are not on sale, whatever the venue chose
  image_url: string | null; // the venue's photo, a path on the site ("/media/<id>"); null = none supplied
};

type TicketType = {
  id: string; name: string;
  price: Money;
  capacity: number;
  remaining: number;      // capacity - sold - seats held by checkouts in progress, >= 0
  early_bird: boolean;    // sold during the event's early access (see Early birds)
  on_sale: boolean;       // the sale phase allows this type right now; seats are a separate question (`remaining`)
};

type EarlyAccess = {
  opens_at: string;        // ISO-8601 UTC: early birds open
  public_sale_at: string;  // ISO-8601 UTC: everything goes on public sale
  phase: "upcoming" | "early" | "public";  // at the time of the answer
};

type Audience = {
  source: "organiser" | "buyers";
  age: string | null;      // organiser: a range such as "25-35"; buyers: "18-24" | "25-34" | "35-44" | "45+"
  genres: string[];        // buyers: the two most common genres; organiser: always []
  style: string | null;    // organiser: a few words; buyers: always null
};

type Event = {
  slug: string; title: string; description: string; lineup: string;
  date: string;             // first (or only) day
  end_date: string | null;  // last day of a multi-day event
  doors: string | null;     // "23:00", venue-local
  starts_at: string | null; // date + doors as ISO-8601 with offset
  min_age: number;
  tonight: boolean;         // running now, by the venue's clock (a night lasts until 06:00)
  past: boolean;            // over; cannot be bought
  on_sale: boolean;         // false while the venue cannot receive payments
  currency: string;
  url: string;              // path of the web page, e.g. "/events/some-slug"
  venue: Venue;
  ticket_types: TicketType[];
  pass: { accepted: boolean; seats_remaining: number }; // see Passes
  early_access: EarlyAccess | null;  // null = no early access: everything is on sale as usual
  audience: Audience | null;         // "crowd": information only, see Taste profile and crowd
  image_url: string | null;      // mini-poster background, a path on the site: the event's own picture, else the venue's photo; null = draw the poster without one
  soundcloud_url: string | null; // "https://soundcloud.com/<artist>/<track>": a track by the main artist; load a player only when the user asks to listen
};
```

Paths in `image_url` are relative to the site (like `url`); `/media/<id>` never changes content
and may be cached for good.

Everything in `Event` is the same for every caller (these answers are cached). What depends on
the account is under `/api/v1/me/...`.

## GET /api/v1/events

Upcoming events (not over yet in their venue's timezone), ordered by `date` then `slug`.

| Query | Meaning |
|---|---|
| `type` | `club` or `festival` |
| `country` | ISO-3166 alpha-2, case-insensitive |
| `city` | exact city name, case-insensitive |
| `tonight` | `true` / `1`: only events running tonight |
| `pass` | `true` / `1`: only events that can be reserved with a pass |
| `limit` | 1–100, default 30 |
| `cursor` | `pagination.next_cursor` of the previous page |

```json
{
  "data": [ { "slug": "meridian-voltage-tonight", "title": "Voltage", "date": "2026-12-04", "...": "..." } ],
  "pagination": { "next_cursor": "WyIyMDI2LTEyLTA0IiwibWVyaWRpYW4tdm9sdGFnZS10b25pZ2h0Il0", "has_more": true }
}
```

Errors: `invalid_request`, `invalid_cursor` (400).

## GET /api/v1/events/{slug}

`{"data": Event}`. Past events are still returned, with `past: true`.
Errors: `event_not_found` (404).

## GET /api/v1/filters

Filter values that currently have at least one upcoming event (`types`, `countries`, `pass`),
and the choices a taste profile accepts (`genres`, `cities`):

```json
{ "data": { "types": ["club", "festival"], "countries": [ { "country": "IT", "cities": ["Milano", "Roma"] } ], "pass": true,
            "genres": ["disco", "house", "techno"], "cities": ["Milano", "Roma", "Split"] } }
```

`pass` is true when the "pass accepted" filter would return something. `genres` (lowercase) and
`cities` (as the catalogue spells them) cover every venue in the catalogue, with or without
an upcoming event: they are exactly what `PUT /api/v1/me/profile` accepts.

## Early birds

An event can have an early-access window: `early_access.opens_at` to
`early_access.public_sale_at`. The phase follows the clock:

| `phase` | What can be bought | By whom |
|---|---|---|
| `upcoming` (before `opens_at`) | nothing: every ticket type has `on_sale: false` | nobody |
| `early` (until `public_sale_at`) | only ticket types with `early_bird: true` | accounts on this event's early-bird list, or holding a pass that is valid now |
| `public` (from `public_sale_at`) | every ticket type with seats left | everyone who may buy |

`early_access: null` means the event has no early access and sells as always. The rule is
enforced in one place, at checkout (both `POST /api/v1/checkout` and
`POST /api/v1/checkout/apple-pay`, and pass reservations): see `not_on_sale_yet` and
`early_access_only` there. Joining a list is free and promises nothing about seats.

### GET /api/v1/early-birds

Public. `{"data": Event[]}`: upcoming events at venues of type `festival` whose early access is
announced or open (`phase` is `upcoming` or `early`), soonest `opens_at` first, at most 50. No
pagination. An event leaves this list when its public sale starts.

### POST /api/v1/events/{slug}/early-bird

*Session* (verified e-mail, confirmed age, as for tickets). No body. Puts the caller on the
event's early-bird list: `200 {"data": {"joined": true}}`. Joining twice changes nothing.
Allowed while the phase is `upcoming` or `early`.

| Code | Status | When |
|---|---|---|
| `auth_required` | 401 | no (valid) session |
| `email_not_verified`, `account_age_unconfirmed` | 403 | as for buying |
| `event_not_found` | 404 | unknown slug |
| `early_access_over` | 409 | the public sale has started, the event is over, or the event has no early access |

60 per account per 10 minutes.

### DELETE /api/v1/events/{slug}/early-bird

*Session.* Takes the caller off the list: `200 {"data": {"joined": false}}`. Always allowed,
whatever the phase; leaving twice changes nothing. Errors: `event_not_found` (404).

### GET /api/v1/me/early-birds

*Session* (verified e-mail, confirmed age). `{"data": {"events": string[]}}`: the slugs of the
events whose list the caller is on, latest joined first, whatever their phase now. Only ever
the caller's own; who else is on a list, or how many, is not available anywhere.

## POST /api/v1/checkout

*Session required.* Reserves the seats for about 30 minutes and creates a Stripe Checkout
Session (destination charge to the venue, in the venue's currency) for the signed-in
account: its e-mail is passed to Stripe, and the paid order appears in `/api/v1/me/tickets`.

```json
{ "event": "meridian-voltage-tonight", "ticket_type": "standard", "quantity": 2,
  "campaign": "spring-promo" }
```

`quantity` is an integer 1–10. `campaign` is optional (letters, digits, `.`, `_`, `-`;
other characters are dropped). The legal-age confirmation comes from the account, not from
this request. Only when the event's `min_age` is above 18 must
the body also carry `"age_confirmed": true`.

`201`:

```json
{ "data": { "url": "https://checkout.stripe.com/c/pay/cs_...", "session_id": "cs_...", "expires_at": "2026-12-04T21:31:00.000Z" } }
```

Open `url` in a browser. After payment the buyer lands on
`/order/success?session_id=...`, which shows the QR codes as soon as the Stripe webhook has
stored the order (usually within seconds; the page reloads itself until then). Nothing is
e-mailed. In the app, poll `GET /api/v1/me/tickets` for the order whose `payment_ref` equals
this `session_id`.

| Code | Status | When |
|---|---|---|
| `auth_required` | 401 | no (valid) session |
| `email_not_verified` | 403 | the account's e-mail is not verified: only an e-mail account made before those closed and never confirmed (signing in with Apple or Google using the same address fixes it) |
| `account_age_unconfirmed` | 403 | the account has not confirmed 18+ yet (`POST /api/v1/me/complete`) |
| `age_not_confirmed` | 400 | event with `min_age` > 18 and `age_confirmed` is not `true` |
| `event_not_found`, `ticket_type_not_found` | 404 | unknown slug / id |
| `event_past` | 409 | the event is over |
| `not_on_sale_yet` | 409 | early birds: the sale has not opened (`upcoming`), or this ticket type is not an early-bird type and the public sale has not started. The message carries the date in the venue's timezone |
| `early_access_only` | 403 | early birds: phase `early` and the account is neither on the event's early-bird list nor a pass holder |
| `not_enough_tickets` | 409 | `remaining < quantity` (message says how many are left) |
| `venue_not_payable` | 409 | the venue has no Stripe account yet |
| `payment_provider_error` | 502 | Stripe refused to create the session |

Our commission (Stripe's application fee) is `round(total x percent / 100)`, never more than
the total, where `percent` is the ticket type's own `commission_percent` when it has one and
the venue's otherwise.

## GET /api/v1/payments

Public. Which ways to pay are switched on, so the app shows only buttons that work.

```json
{ "data": { "checkout_page": true, "apple_pay": { "merchant_id": "merchant.com.example", "merchant_country": "IT", "publishable_key": "pk_live_..." } } }
```

`apple_pay` is `null` until `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` and
`APPLE_PAY_MERCHANT_ID` are set.

## POST /api/v1/checkout/apple-pay

Apple Pay in the iPhone app. Same body, session rule and errors as `POST /api/v1/checkout`,
plus 503 `not_configured` when Apple Pay is not set up. The site holds the seats and creates a
Stripe PaymentIntent (the venue is paid through Connect, our commission is the application
fee); the app confirms it with Stripe's iOS library using `client_secret`.

```json
{ "data": { "payment_intent": "pi_...", "client_secret": "pi_..._secret_...", "amount": { "amount": 3000, "currency": "eur" },
  "label": "Opening Night — General × 2", "merchant_id": "merchant.com.example", "merchant_country": "IT",
  "publishable_key": "pk_live_...", "expires_at": "2026-12-04T21:31:00.000Z" } }
```

The order and tickets are created only by the Stripe webhook (`payment_intent.succeeded`), never
by the app. Once it has run, `GET /api/v1/me/tickets` lists the order with `payment_ref` equal to
`payment_intent`: show its QR codes. `payment_intent.canceled` releases the seats; an unpaid hold
also expires at `expires_at`.

## POST /api/v1/voice-order

Turns one spoken (or typed) sentence into a proposed order. It never charges and never
creates a checkout: on a `match`, show the proposal and call `/api/v1/checkout` (session
required) when the signed-in buyer presses Pay. This route itself is public.

```json
{ "transcript": "two tickets for Voltage tonight",
  "history": [ { "role": "user", "content": "..." }, { "role": "assistant", "content": "..." } ],
  "timezone": "Europe/Rome" }
```

`transcript`: 1–500 characters. `history` (optional): up to 8 earlier turns of this
conversation, oldest first. `timezone` (optional): the buyer's IANA timezone, used to
resolve "tonight" / "Saturday"; defaults to the site timezone.

`data` is one of:

```json
{ "status": "match", "event": "meridian-voltage-tonight", "ticket_type": "standard", "quantity": 2,
  "summary": "Two standard tickets for Voltage at Club Meridian tonight, 36 euros in total. Check the order and press Pay.",
  "details": { "title": "Voltage", "venue": "Club Meridian", "date": "2026-12-04", "ticket_name": "Standard",
               "unit_price": { "amount": 1800, "currency": "eur" }, "total": { "amount": 3600, "currency": "eur" }, "min_age": 18 } }
```
```json
{ "status": "clarify", "question": "Voltage tonight or Mirrorball Saturday?" }
```
```json
{ "status": "none", "message": "I could not find an event like that." }
```

`summary`, `question` and `message` are written by the model in the buyer's language and are
meant to be spoken. `event`, `ticket_type`, `quantity` and everything in `details` have been
checked against the database (the event is upcoming and on sale, the type exists and is in
its sale window, enough tickets remain); show prices from `details`, not from `summary`. A
`match` for an early-bird type says nothing about the account: checkout still decides.

Errors: `voice_unavailable` (502), `voice_busy` (503), `not_configured` (503).

## Accounts

Since 2026-12-05 accounts exist only through **Sign in with Apple** (the app) and **Apple or
Google** (the website). There are no passwords, no confirmation codes and no reset links.

```ts
type User = {
  id: string; email: string; name: string;
  email_verified: boolean;   // true for every Apple / Google account; false only for an e-mail account made before those closed and never confirmed
  age_confirmed: boolean;    // "I am of legal age (18+)"
  marketing_opt_in: boolean; // recorded choice from before marketing e-mail stopped; nothing sets it any more
  has_password: boolean;     // true only for an account made with e-mail + password before those closed; no password signs anyone in
  created_at: string;        // ISO-8601
  profile: Profile;          // the optional taste profile, see Taste profile and crowd
};
type Profile = {
  genres: string[];                                      // lowercase, from GET /api/v1/filters
  age_group: "18-24" | "25-34" | "35-44" | "45+" | null;
  night_types: ("club" | "festival")[];
  cities: string[];                                      // as GET /api/v1/filters spells them
  completed: boolean;                                    // saved (or skipped) at least once
};
type Session = { token: string; expires_at: string; user: User };
```

Keep `token` in the Keychain and send it as `Authorization: Bearer <token>`. It is valid for 30
days and is revoked by logout; treat any `401 auth_required` as "token gone, sign in again".

### POST /api/v1/auth/apple

Public. Sign in with Apple from the app: `{ "identity_token": "<Apple's JWT>", "nonce": "<the raw
value whose SHA-256 the app gave Apple>", "name": "Ada" }` (`name` optional: Apple shares it only on
the first authorisation). `200 {"data": Session}`. The first sign-in creates the account, already
verified; an account with the same verified e-mail (also one made with e-mail + password before
those closed) is signed in instead of duplicated. A new account still has to confirm its age
(`POST /api/v1/me/complete`) before it can buy.

| Code | Status | When |
|---|---|---|
| `oauth_failed` | 401 | the token is not Apple's, not for this app, expired, or the nonce does not match |
| `oauth_email_unverified` | 403 | a new Apple identity without a verified e-mail |
| `rate_limited` | 429 | more than 20 per IP in 15 minutes |
| `not_configured` | 503 | `APPLE_APP_BUNDLE_ID` is not set on the server |

### POST /api/v1/auth/dev (development only)

Public, and **only on a development server**: with `NODE_ENV=production` it answers
`404 not_found` and creates nothing. For the app's automated UI tests. Body `{ "name": "UI Robot" }`
or `{}` or no body (`name` optional, a string; default `"Test Buyer"`). `201 {"data": Session}`
for a brand-new account (`dev-<random>@example.test`) that is verified and age-confirmed, so it
can buy at once. Every call makes a new account. Errors (400): `invalid_json` for a body that
is not JSON, `invalid_request` when it is not an object or `name` is not a string.

### POST /api/v1/me/complete

*Session.* `{ "age_confirmed": true }` → `200 {"data": User}` with `age_confirmed: true`. Anything
but a literal `true` gives `400 age_not_confirmed`. `marketing_opt_in`, which old app builds still
send here, is accepted and ignored.

### POST /api/v1/auth/logout

*Session.* Revokes the token it is called with. `200 {"data": {"status": "signed_out"}}`.

### Closed: e-mail + password routes (deprecated)

`POST /api/v1/auth/signup`, `POST /api/v1/auth/verify-code`, `POST /api/v1/auth/resend-code` and
`POST /api/v1/auth/login` are kept because old app builds call them. Whatever the body or session,
they answer:

```json
410 { "error": { "code": "email_accounts_closed", "message": "E-mail accounts are closed: sign in with Apple." } }
```

Show the message and offer Sign in with Apple.

### GET /api/v1/me

*Session.* `{"data": User}`.

### PATCH /api/v1/me

*Session.* Body `{ "name": "Ada Lovelace" }` → `{"data": User}`. How the app adds a name when Sign in
with Apple did not share one (Apple shares it only on the first authorisation; the site also keeps
it if Apple sends it on a later sign-in to an account that has none). Error: `invalid_request` (400)
for an empty name.

### POST /api/v1/me/delete

*Session.* The app's "Delete my account" (Apple requires it inside the app). Body
`{ "confirm": true, "apple_authorization_code"?: "…" }` → `{"data": { "status": "deleted", "apple_revoked": boolean }}`.
For an account that uses Sign in with Apple, the app first asks Apple for a fresh authorization
(the person confirms once more) and sends its `authorizationCode`: the site exchanges it and
revokes Apple's tokens, so NEOPAS leaves the person's "Sign in with Apple" list. This needs the
Sign in with Apple key on the site (`APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`) and
`APPLE_APP_BUNDLE_ID`; the code must belong to the Apple account linked to this NEOPAS account.
The account is deleted even if Apple refuses or the key is missing: then `apple_revoked` is false
and the app tells the person they can remove NEOPAS in Settings › Apple ID › Sign in with Apple.
Sessions, identities and the profile are deleted; orders stay for the venues' records without
name or e-mail, so the tickets no longer show in the app. Errors: `confirmation_required` (400)
without `"confirm": true`, `invalid_request` (400) for a malformed code, `rate_limited` (429).

### GET /api/v1/me/pass-code

*Buyer (confirmed e-mail, legal age).* The account's personal live pass QR:
`{"data": { code, expires_at, valid_seconds, qr_svg, pass: { name, lifetime, valid_until } | null }}`.
One code per account (not per event); it works for `valid_seconds` (45), so ask again while the
screen is open and never store it. At the door the scanner finds the holder's valid pass and their
reservation for the event being scanned, and admits it once, exactly like that reservation's own
live code. Answers on the scanner: `valid`, `already_used`, `no_pass`, `no_reservation`, `expired_code`.

### GET /api/v1/me/tickets

*Session.* The caller's own orders, newest first. Never anyone else's: there is no id
parameter.

```ts
{ data: Array<{
    order_id: string;
    payment_ref: string | null; // the Stripe id the order came from: "cs_..." (Checkout) or "pi_..." (Apple Pay); null for a pass reservation
    created_at: string; quantity: number; amount: Money; ticket_name: string;
    event: { slug: string; title: string; date: string; end_date: string | null; doors: string | null;
             venue: string; city: string; past: boolean };
    tickets: Array<{ code: string; pass_entry: boolean; status: "valid" | "used"; used_at: string | null }>;
}> }
```

Render each `code` as a QR code (the door scanner reads the bare code); a ticket with
`pass_entry: true` has no fixed QR (see Passes). This is the buyer's ticket confirmation: nothing
is e-mailed. Right after paying, find the new order by `payment_ref`: it equals the `session_id`
of `POST /api/v1/checkout` or the `payment_intent` of `POST /api/v1/checkout/apple-pay`. The order
appears once the Stripe webhook has run (usually within seconds), so poll briefly until it does.

Sign-in with Google and account deletion are website flows for now (`/login`, `/account`).

## Taste profile and crowd

Optional answers on the account: music, age group, kind of night, cities. They are used to
suggest events to their owner and, added up over many buyers, to describe the crowd of an
event. They are never a condition for buying, never shown per person, and are deleted with the
account.

### PUT /api/v1/me/profile

*Session.* Body, every field optional:

```json
{ "genres": ["techno", "house"], "age_group": "25-34", "night_types": ["club"], "cities": ["Milano"] }
```

A field left out keeps what is stored; `[]` or `null` clears it. At most 10 genres and 5
cities, each a string of up to 40 characters; genres must be among `filters.genres` and
cities among `filters.cities` (matched ignoring case, stored as the catalogue spells them;
genres are stored lowercase). `age_group` is one of the four groups or `null`; `night_types`
is a list of `"club"` and/or `"festival"`. An empty profile is valid. The first call, also
with `{}` or only empty answers ("Not now"), sets `profile.completed`.

`200 {"data": User}`. Errors: `invalid_request` (400), `auth_required` (401). 60 per account
per 10 minutes.

### GET /api/v1/me/recommendations

*Session.* Upcoming events that fit the caller's profile on at least one count:

```json
{ "data": { "events": [ { "slug": "meridian-voltage-tonight", "reasons": ["genre", "city"] } ] } }
```

`reasons`, always in this order: `genre` (a profile genre is among the venue's genres), `city`
(the venue's city is a profile city), `night_type` (the venue's type), `age` (the profile's age
group overlaps `event.audience.age`). More reasons first, then the sooner date; at most 30;
`[]` for an empty profile. Fetch the events themselves from `GET /api/v1/events`.

### Event.audience ("crowd")

Public and the same for everyone:

- `source: "buyers"` when enough of the event's buyers have answered. A buyer is an account
  with a paid ticket order for the event (a pass reservation does not count), counted once.
  Each figure needs its own 20 answers: `age` is the most common age group, shown only if at
  least 20 buyers gave an age group (otherwise `null`); `genres` are the two most common
  genres, shown only if at least 20 buyers chose at least one genre (otherwise `[]`).
  `style` is `null`.
- otherwise `source: "organiser"` when the event has an organiser statement: `age` (a range
  such as `"25-35"`) and/or `style` (a few words); `genres` is `[]`.
- otherwise `null`.

No count, share or anything about a single person is ever part of the answer.

## Passes

A pass is bought once (3, 6 or 12 months), paid to the platform, and lets its holder reserve
one place per event at venues that accept passes, up to `events_per_month` events per
calendar month. One active pass per account.

```ts
type PassPlan = { id: string; name: string; months: number; price: Money | null;
                  lifetime: boolean;          // never expires; months is then 1200, show "for life"
                  events_per_month: number; purchasable: boolean };
type PassOffer = { enabled: boolean;          // at least one plan can be bought now
                   plans: PassPlan[];
                   coverage: { venues: number; upcoming_events: number };
                   cancel_hours: number };
type PassReservation = {
  id: string;
  event: { slug: string; title: string; date: string; doors: string | null; venue: string; city: string };
  month: string;                 // "YYYY-MM" (venue time): the month whose cap it counts toward
  ticket_code: string;           // render as QR, same as a bought ticket
  status: "upcoming" | "used" | "past";
  cancellable: boolean;
  cancel_until: string | null;   // ISO-8601
};
type MyPass = {
  id: string; plan: { id: string; name: string; months: number; lifetime: boolean };   // lifetime: do not show valid_until
  valid_from: string; valid_until: string;   // ISO-8601; valid_until = payment time + N calendar months
  events_per_month: number; price: Money;    // as bought; later plan changes do not alter it
  usage: Array<{ month: string; used: number; remaining: number }>;
  reservations: PassReservation[];
};
```

Rules a client should know:

- An event can be reserved when `event.pass.accepted` is true and `event.pass.seats_remaining > 0`.
  `accepted` needs all of: the venue opted in, passes are enabled with at least one priced
  plan, the venue's currency equals the pass currency, and the event has pass seats.
- The cap is per calendar month in the venue's timezone, by the event's first day. A partial
  first or last month of the pass gets the full cap. A reservation that is not cancelled
  counts against the cap whether or not the holder shows up.
- A reservation takes one seat from the event's pass allotment and one from the ticket type
  the venue assigned to passes.

### GET /api/v1/passes

Public. `{"data": PassOffer}`. Plans with `price: null` are announced but not purchasable.

### POST /api/v1/passes/checkout

*Session* (verified e-mail, confirmed age, as for tickets). `{ "plan": "pass-6" }` gives
`201 {"data": {"url": "...", "session_id": "...", "expires_at": "..."}}`: a Stripe Checkout page. The pass
exists once the payment webhook arrives, usually within seconds; poll `GET /api/v1/me/pass`.
Errors: `plan_not_found` (404), `pass_not_on_sale` (409), `pass_already_active` (409),
`auth_required` (401), `email_not_verified` / `account_age_unconfirmed` (403). 10 per IP per 10 min.

### GET /api/v1/me/pass

*Session.* `{"data": MyPass | null}`. Only ever the caller's own pass.

### POST /api/v1/events/{slug}/pass-reservation

*Session.* Body optional: `{ "age_confirmed": true }`, needed only when the event's
`min_age` is above 18. `201 {"data": {id, event, ticket_code, month, used_this_month, events_per_month}}`.

| Code | Status | Meaning |
|---|---|---|
| `no_active_pass` | 403 | the caller has no pass that is valid now |
| `event_not_found` | 404 | |
| `event_past` | 409 | |
| `pass_not_accepted` | 409 | venue or event not covered (also: currency differs, no pass seats) |
| `age_not_confirmed` | 400 | `min_age` above 18 and `age_confirmed` not sent |
| `outside_pass_validity` | 409 | the event day is before the pass starts or after it ends |
| `not_on_sale_yet` | 409 | early birds: the sale has not opened, or (during early access) the ticket type assigned to passes is not an early-bird type |
| `already_reserved` | 409 | one live reservation per event |
| `monthly_cap_reached` | 409 | |
| `pass_seats_taken` | 409 | allotment used up, or the pass ticket type is sold out |

### DELETE /api/v1/events/{slug}/pass-reservation

*Session.* Cancels until `cancel_hours` before doors (00:00 of the event day when the event
has no doors time); frees the seat and the monthly slot.
`200 {"data": {"status": "cancelled", ...}}`. Errors: `reservation_not_found` (404),
`cancel_too_late` (409), `already_used` (409).

## Discover

Events that are **not sold here**: name, place, dates and a link to the organiser's own
site. They are a separate list: no checkout, pass or ticket route accepts their slugs
(`event_not_found`).

```ts
type Discover = {
  slug: string; name: string; type: "club" | "festival";
  city: string; country: string;
  location: { latitude: number; longitude: number } | null;
  genres: string;
  date: string; end_date: string | null;
  official_url: string;        // always https; third-party text, open it in the browser only
  verified_on: string | null;  // YYYY-MM-DD the listing was last checked
  url: string;                 // "/discover/some-slug"
};
```

### GET /api/v1/discover

Listings whose last day (UTC) has not passed, ordered by `date` then `slug`.

| Query | Meaning |
|---|---|
| `type` | `club` or `festival` |
| `country` | ISO-3166 alpha-2 |
| `region` | `europe`, `americas`, `africa-middle-east` or `asia-pacific`. Decided from the coordinates; every coordinate is in exactly one region (Americas: west of 32°W; Asia-Pacific: from 60°E, plus Central Asia; Africa & Middle East: south of the Mediterranean, plus Turkey, the Caucasus, the Levant, Arabia and Iran; Europe: the rest, including Cyprus, the Canaries and Russia west of 60°E). Listings without coordinates have no region. |
| `limit` | 1–100, default 30 |
| `cursor` | `pagination.next_cursor` of the previous page |

`{"data": Discover[], "pagination": {...}}`. Errors: `invalid_request`, `invalid_cursor` (400).

## Unversioned routes

Kept for the agency tooling and operations; same services underneath, same error shape.

| Route | Notes |
|---|---|
| `POST /api/admin/sync` | `Authorization: Bearer <ADMIN_TOKEN>`. Body `{clubs:[...], events:[...], passes?: {...}, discover?: [...]}`. Upserts clubs and events; never deletes them; never changes `sold`. All-or-nothing: one invalid item rejects the whole call with the list of problems. Returns `{ok, clubs, events, ticket_types}` plus `pass_plans` / `discover` when those keys were sent. |
| `POST /api/admin/media` | `Authorization: Bearer <ADMIN_TOKEN>`. Body: the raw bytes of one JPEG, PNG or WebP picture (at most 2 MB; the format is read from the bytes). Stores it once per content and returns `201 {id, content_type, size}`; `id` (`<sha256>.jpg`) is what `image` takes in the next sync. Served publicly at `GET /media/<id>`. |
| `GET /api/admin/passes/summary` | `Authorization: Bearer <ADMIN_TOKEN>`. `{generated_at, enabled, plans, needs_refund, venues}`: per plan `sold`, `active`, `revenue`; `needs_refund[]` (a second pass paid while one was active: recorded, never usable, refund it by hand in Stripe); per venue `reservations`, `cancelled`, `entries`, `fees_owed`, `fees_unsettled`, and `events[]` with the same counts per event. |
| `POST /api/admin/devboard` | `Authorization: Bearer <ADMIN_TOKEN>`. Body: the development snapshot (one JSON object, at most 1 MB). Replaces the previous one; returns `{ok, published_at, skipped}`. Shown only on the owner's `/development` page; see Development snapshot below. |
| `POST /api/development/login`, `POST /api/development/logout` | Form posts from the website's `/development` page (field `passphrase`); they answer with a redirect back to it (`?error=wrong_passphrase`, `rate_limited`, `not_configured` or `cross_site_request` when sign-in fails). Website only: not for the app. Login is limited to 10 attempts per 15 min per IP; it needs `OWNER_PASSPHRASE` (12+ characters) and the server key (`AUTH_SECRET`), and answers `not_configured` without either, on a development server too. |
| `GET /api/events` | `{"events": Event[]}`: every upcoming event (max 500), no pagination. |
| `POST /api/checkout` | Same body and session rule as v1 (401 `auth_required` without one); returns `{"url": "..."}`. |
| `POST /api/voice-order` | Same body as v1; returns the result object without the `data` wrapper. |
| `POST /api/stripe/webhook` | Stripe-signed. |
| `POST /api/scan/login` | `{pin}` → `{ok: true}` and the httpOnly cookie `staff_session` (12 h, `SameSite=Strict`, `Secure` in production), signed with the server key (`AUTH_SECRET`), never with the PIN. 10 attempts per 15 min per IP (`429 rate_limited`). `401 wrong_pin`. `503 not_configured` while `STAFF_PIN` is unset or, in production, `AUTH_SECRET` is unset or shorter than 32 characters: nobody can sign in, and the server log names the variable. |
| `POST /api/scan` | Staff cookie; `401 staff_login_required` without a valid one (also when the PIN or the server key has changed since it was issued, or is not configured). `{code, event}` → `{result: "valid", used_at, ticket_type, pass}` (`pass: true` for a pass reservation) \| `{result: "already_used", used_at}` \| `{result: "wrong_event", ticket_event}` \| `{result: "no_pass"}` / `{result: "no_reservation"}` (personal pass QR) \| `{result: "unknown"}`. |
| `POST /api/unsubscribe` | Form post from the `/unsubscribe` page (`email`, `sig`). |

### Development snapshot

`POST /api/admin/devboard` is called by `python3 tools/devboard.py publish`. It feeds the owner's
`/development` page on the website and nothing else: no `/api/v1` route returns any of it, and
the iPhone app does not use it.

- **Who**: `Authorization: Bearer <ADMIN_TOKEN>`, the same token as `POST /api/admin/sync`,
  checked before the body is read. `401 unauthorized` without it, `503 not_configured` when the
  site has no `ADMIN_TOKEN`.
- **Body**: one JSON object, at most 1 MB, with a non-empty string `generated_at` (the ISO time
  the tool built it). Anything else is refused: `400 invalid_request` (not an object, no
  `generated_at`, a NUL character `\u0000` anywhere, text that is not well-formed Unicode such as
  half of a surrogate pair (`"\ud800"`), nesting deeper than 12 levels), `400 invalid_json`,
  `413 payload_too_large`. A refused call leaves the stored snapshot as it was.
- **Effect**: the snapshot is stored whole, unknown fields included, and replaces the previous
  one (only the latest is kept). The page shows it from the next request.
- **Answer**: `200 { "ok": true, "published_at": "2026-12-05T21:30:00.000Z", "skipped": 0 }`.
  `skipped` counts the entries the page will leave out because they do not have the shape below.

```ts
type DevBoardSnapshot = {
  generated_at: string;                       // required
  commit?: string; branch?: string;
  totals?: Record<string, number | string>;   // small figures for the header; shown in alphabetical order of their labels
  status?: { stage: string; summary: string; updated: string };
  waiting_on_owner?: { id: string; title: string; how?: string; links?: string[]; blocks?: string[]; since?: string }[];
  next_up?: { id: string; title: string; why?: string; area?: string; who?: string }[];   // the first three are shown
  in_progress?: { id: string; title: string; area?: string; who?: string; since?: string }[];
  roadmap?: { id: string; title: string; area: string; horizon: "now" | "next" | "later";
              status: "not_started" | "in_progress" | "blocked" | "done"; size?: "S" | "M" | "L";
              depends_on?: string[]; note?: string }[];
  releases?: { product: string; version: string; status: string; date?: string; notes?: string[] }[];
  milestones?: { id: string; title: string; status: string; exit?: string; done?: number; total?: number }[];
  sprints?: { id: string; title: string; date: string; commits: number; added?: number; removed?: number; areas?: string[] }[];
  issues?: { id: string; title: string; severity: "high" | "medium" | "low"; area?: string; status: "open" | "closed"; note?: string }[];
  decisions?: { date: string; decision: string }[];
  system?: { components?: { id: string; name: string; what: string; tech?: string; where?: string; talks_to?: string[] }[];
             flows?: { title: string; steps: string[] }[] };
  agents?: { name: string; group: string; does: string }[];
};
```

How the page reads it (`cleanSnapshot` in `backend/services/devboard.ts`):

- Every field except `generated_at` may be missing; a missing or empty section is not shown.
  Fields that are not listed above are ignored.
- An entry is shown when it has every field without a `?` above, of the right kind; otherwise that
  entry (not the whole snapshot) is left out and counted in `skipped`. A text field also accepts a
  number; `horizon`, `status`, `severity` and `size` are read without regard to case. An optional
  field of the wrong kind is dropped and the entry kept.
- All text is printed as plain text. Only entries of `links` that are plain `https://` addresses
  become links: printable ASCII only (no spaces, no letters of other alphabets, no invisible or
  direction-changing characters; write a non-Latin name in its `xn--` form and percent-encode the
  path), no credentials, quotes, angle brackets or backslashes, at most 2000 characters. The
  others are printed as text.
- Ids may repeat (several entries of `sprints` can share one id).

### Sync fields

`clubs[]`: `slug`, `name`, `city`, `address`, `genres` (string or list), `commission_percent`
(0–100), `stripe_account` (`acct_...` or null), and optionally `type` (`"club"` default, or
`"festival"`), `country` (ISO-2), `timezone` (IANA, default `SITE_TIMEZONE`), `currency`
(ISO-4217, default `CURRENCY`), `latitude` (-90..90) and `longitude` (-180..180) in decimal
degrees. Coordinates must be given together; leaving both out keeps what is stored, sending
both as `null` clears them. Venues without coordinates are sold normally but do not appear on
the map.

`events[]`: `slug`, `club`, `title`, `date` (`YYYY-MM-DD`), `doors` (`HH:MM` or empty),
`min_age` (default 18), `lineup` (string or list), `description`, optional `end_date`
(`YYYY-MM-DD` or null), `ticket_types[]`: `id`, `name`, `price` (decimal major units of the
venue currency, e.g. `15` or `15.50`), `capacity`.

Early-bird and audience fields, all optional; a payload without them works as before and a
field left out keeps what is stored. `events[]`: `early_opens_at` and `public_sale_at`
(ISO-8601 with `Z` or an offset, e.g. `2027-03-01T09:00:00Z`; given together, the first before
the second; both `null` switches early access off), `audience_age` (`"25-35"`: two two-digit
ages, the lower first, or `null`), `audience_style` (one line of at most 120 characters, or
`null`). `ticket_types[]`: `early_bird` (boolean; `false` for a new ticket type) and
`commission_percent` (0–100, replaces the venue's commission for this ticket type; `null` =
the venue's). An event with early access must have at least one `early_bird` ticket type,
counting what is already stored.

Pass fields, all optional. `clubs[]`: `pass_accepted` (boolean), `pass_fee_percent` (0–100:
the share of the pass ticket type's price the venue is owed per scanned pass entry).
`events[]`: `pass_seats` (integer >= 0, at most the capacity of the pass ticket type) and
`pass_ticket_type` (the `id` of one of the event's ticket types; required when
`pass_seats > 0`). Fields left out keep what is stored.

Poster and music fields, all optional; left out keeps what is stored, `null` clears.
`clubs[]`: `image` (the venue's photo: an `id` from `POST /api/admin/media`). `events[]`:
`image` (a picture of the event's own, used instead of the venue's photo) and `soundcloud_url`
(`https://soundcloud.com/<artist>/<track>`, one track by the main artist; stored normalised,
without query or fragment; playlists and profile pages are refused). Naming an image that was
not uploaded rejects the call.

`passes` (top level, optional; leaving it out changes nothing):

```json
{ "enabled": true, "currency": "eur",
  "plans": [ { "id": "pass-3", "name": "3 months", "months": 3, "price": 149, "events_per_month": 4 } ] }
```

`months` is 3, 6 or 12; `price` is decimal major units or `null` (not priced: shown, not
sold). A plan missing from a later payload is taken off sale but kept, because sold passes
refer to it. Passes only cover venues whose `currency` equals `passes.currency`.

`discover` (top level, optional): the **complete** list of information-only listings. Every
item is upserted by `slug` and stored listings missing from the array are removed; `[]`
clears them; leaving the key out changes nothing.

```json
{ "slug": "some-festival-2027", "name": "Some Festival", "type": "festival", "city": "Bogotá",
  "country": "CO", "latitude": 4.711, "longitude": -74.0721, "genres": "techno, house",
  "date": "2027-02-10", "end_date": "2027-02-12",
  "official_url": "https://example.com/tickets", "verified_on": "2027-01-10" }
```

Validation is strict and the whole call is rejected on any error: `official_url` must be an
absolute `https://` URL (no credentials, no spaces or quotes, at most 500 characters);
`latitude` and `longitude` are numbers given together or both `null`; text fields are single
line and capped (`name` 200, `city` 100, `genres` 200); `country` is ISO-2 or `""`;
`verified_on` is `YYYY-MM-DD` or `""`. The site never fetches `official_url` and never
redirects to it; it is only printed as a link.
