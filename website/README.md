# Ticket site

Sells tickets for club nights and festivals on behalf of venues (Stripe Connect destination
charges, the agency keeps a commission), keeps the QR tickets in the buyer's account (website
and iPhone app), and scans them at the door. It sends no e-mail of any kind.
Next.js (App Router, TypeScript) + Postgres. No UI framework, plain CSS.

## Run it locally

Needs Node 20+ (built on Node 25). No database server and no API keys are required.

```bash
npm install
npm run seed     # fictional venues/events into ./.pglite (stop the dev server first)
npm run dev      # http://localhost:3000
npm test         # service-layer tests on an in-memory database
npm run build    # production build
```

Without `DATABASE_URL` the site uses an embedded PGlite database stored in `./.pglite`, so
seeded data survives restarts. PGlite allows one process at a time: run `npm run seed` while
the dev server is stopped. Re-run it when the sample dates have gone stale (they are relative
to the day you seed). All sample names are invented; keep it that way until reseller
agreements exist.

`npm run build` without `DATABASE_URL` prerenders the home page against an empty in-memory
database (so a build never fights the dev server over `./.pglite`); under `npm start` the
real data appears on the first revalidation, up to a minute later. `npm run dev` always
shows live data.

To try the keyed features, copy `.env.example` to `.env.local` and fill in what you have.
Anything without its key answers with `{"error":{"code":"not_configured",...}}` naming the
missing variable; nothing fails at build or start-up.

## Environment variables

| Variable | Used for |
|---|---|
| `DATABASE_URL` | Postgres (Neon). Unset = local PGlite. Required on Vercel. |
| `STRIPE_SECRET_KEY` | Creating Checkout Sessions (platform account with Connect). |
| `STRIPE_WEBHOOK_SECRET` | Verifying `POST /api/stripe/webhook`. |
| `SITE_URL` | Public base URL (Stripe and sign-in return URLs). |
| `ADMIN_TOKEN` | Bearer token for `POST /api/admin/sync` (`SITE_ADMIN_TOKEN` in the Python tools). |
| `STAFF_PIN` | PIN for `/scan`. The staff session it opens is signed with `AUTH_SECRET`, so in production the scanner needs both. See Door scanner under How it behaves. |
| `OWNER_PASSPHRASE` | Passphrase for `/development`, the owner's internal page: at least 12 characters, generated (`openssl rand -base64 18`), not the staff PIN or the admin token. Unset or shorter = the page says it is not set up, on a development server too. See Development board. |
| `UNSUBSCRIBE_SECRET` | HMAC key for unsubscribe links (in e-mails sent before e-mail stopped; they keep working). |
| `HUBSPOT_ACCESS_TOKEN` | Unsubscribe and account deletion set `agency_opt_in=false`. Nothing else is sent to HubSpot. |
| `PASS_CANCEL_HOURS` | Hours before doors until which a pass reservation can be cancelled. Default 24. |
| `AUTH_SECRET` | 32+ random characters. Signs the OAuth round-trip cookie, the browse-gate pass, the owner's session on `/development` and the door staff's session on `/scan`. Needed in production for Google / Apple sign-in, the gate, `/development` and `/scan`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in. Unset = button hidden. Redirect URI `{SITE_URL}/api/auth/oauth/google/callback`. |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Sign in with Apple (Services ID, team, key id, `.p8` content). Unset = button hidden. Return URL `{SITE_URL}/api/auth/oauth/apple/callback`. |
| `REQUIRE_LOGIN_TO_BROWSE` | `true` = everything except sign-in, sign-up and legal pages needs an account. Default `false`. |
| `ANTHROPIC_API_KEY` | Voice buying (`claude-haiku-5-5`). |
| `CURRENCY` | Default currency for venues synced without one (default `eur`). |
| `SITE_TIMEZONE` | Default timezone for venues synced without one and for voice "today" (default `Europe/Rome`). |

## Folder tree and layering

```
app/                 the address book (required by Next.js): one file per page and per API address, kept thin
  api/               -> hands the request to backend/ and answers
  <pages>            -> ask backend/ for data and render it with frontend/
frontend/            everything that renders
  components/        one folder per subject: account, events, checkout, passes, map, door, layout,
                     development (the owner's page)
  hooks/             client hooks: useSpeech, useQrScanner, useSignedIn, useAccount, useSalePhase,
                     useEarlyBirds, useRecommendations
  styles/            tokens.css (every colour, size, space, timing) + one stylesheet per area
  messages.ts        every UI string (English; add a language by adding an object); all of it
                     reaches the browser, so the owner's page keeps its labels apart in
  messages.development.ts   (imported by app/development and components/development only)
  api.ts             callApi(): the only way the browser talks to the back end
backend/             everything that runs only on the server
  access.ts          THE access policy: who may browse, who may buy (one config point)
  session-http.ts    session cookies, bearer tokens, same-origin (CSRF) check
  http.ts            reply(): the only way a JSON endpoint answers
  db/                the single database module (pg or PGlite) + migration runner
  services/          all business logic: events, map, sync, checkout, tickets, scan, voice, unsubscribe,
                     auth (sessions, Apple / Google sign-in, development sign-in), account (name, age, tickets, deletion),
                     passes, pass-reservations, pass-entries, discover (information-only listings),
                     early-birds (the early-bird list), profile (taste profile, recommendations),
                     audience (the public "crowd" of an event),
                     devboard (the owner's Development page: the published snapshot and the passphrase gate)
  integrations/      stripe, hubspot, anthropic, oauth, apple-native (the only code that calls third parties)
database/            the data
  migrations/        SQL, numbered, applied automatically on first database use
  SCHEMA.md          every table, column, key and rule + a relationship diagram (generated: npm run db:docs)
  describe.ts        the generator of SCHEMA.md
  seed.ts            fictional sample data (npm run seed)
shared/              what both sides agree on
  contract.ts        every endpoint: what goes in, what comes back, who may call it
  types.ts           the data shapes the contract uses
  validation.ts      input rules (authoritative in the back end, early feedback in the front end)
  sale.ts            early birds: which sale phase an event is in (one definition for both sides)
  money.ts time.ts regions.ts browse.ts next.ts
proxy.ts             applies the optional browse gate from access.ts before every request
tests/               npm test
docs/                api.md (JSON API in prose), ios.md (native app notes)
.github/workflows/   ci.yml: type-check, tests and build on every push
```

Rules:

- `frontend` never imports from `@backend`. Only server components and route handlers in
  `app` do, and they pass plain data (the `@shared` types) down to frontend components.
- `backend` never imports from `@frontend`.
- Pages and API routes call the same service functions; there is no page-only data logic.
- Services take the database and their third-party calls as arguments, which is what lets
  the tests run them with fakes.

## Front end ↔ back end contract

`shared/contract.ts` lists every endpoint with the exact shape of its input and its answer.
Both sides compile against it, so a mismatch is a build error, not a bug found by a customer:

```ts
// front end
const { url } = await callApi("POST /api/v1/checkout", { body: { event, ticket_type, quantity } });
// back end (app/api/v1/checkout/route.ts)
export const POST = route(async (req) => reply("POST /api/v1/checkout", await runCheckout(req)));
```

To add an endpoint: add it to `ApiContract` and `API_ROUTES`, create `app/api/.../route.ts`
answering with `reply("<its name>", data)`, call it with `callApi`. An endpoint is never
removed (an app build may call it): when it closes, its entry gets `gone: "<error code>"` and
`status: 410`, and its route file becomes `export const POST = gone("<its name>")`. HTML forms
(account, sign-out) are in `FORM_ROUTES` with their field names; routes called by other systems
(Stripe, the agency tools, Google/Apple) are in `OTHER_ROUTES`. `tests/contract.test.ts` fails
when a route file is not listed, a listed one does not exist, a form's fields differ, or the
browser calls the back end other than through `callApi`.

## Database

PostgreSQL, 21 tables: 18 in the four groups below plus three technical ones (`rate_limits`, `schema_migrations`, and `dev_board` for the owner's Development page). Full reference with the relationship diagram:
[database/SCHEMA.md](database/SCHEMA.md).

| Group | Tables | Holds |
|---|---|---|
| People | `users`, `identities`, `sessions`, `auth_tokens`, `early_bird_signups` | everyone registered (with the optional taste profile), their Google/Apple links, sign-ins, consent, early-bird lists |
| Catalogue | `clubs`, `events`, `ticket_types`, `discover_listings`, `media` | what is on sale, what is listed for information, and the poster pictures |
| Purchases | `orders`, `tickets`, `checkout_holds` | every purchase, every ticket (QR) and whether it was used |
| Passes | `pass_plans`, `pass_config`, `passes`, `pass_reservations`, `pass_entries` | passes on offer, passes bought, entries reserved and scanned |

To change the schema add `database/migrations/NNN_name.sql` (idempotent statements), describe
any new table in `database/describe.ts`, and run `npm run db:docs`.

## Look

Minimal and black: `#000` background, hairline borders, off-white text, a light system
grotesque (no font request) and one warm accent (`--accent`) used only for the primary
button, the selected state and "tonight". Sold-out and errors are a muted red. The only
loud colours are the door scanner's green/red verdict. Motion is limited to short
opacity/translate fades and is switched off under `prefers-reduced-motion`. No stylesheet
other than `tokens.css` contains a colour value.

## How it behaves

- **Venues**: the table and the sync contract say `clubs`; the UI and the v1 API say "venue".
  A venue is a `club` or a `festival`, with its own country, timezone and currency.
- **Dates** are venue-local calendar days. A night belongs to the day it started until 06:00
  the next morning, so a Saturday party is "tonight" and on sale until Sunday 06:00 venue
  time. Multi-day events run until their `end_date`.
- **Money** is integer minor units everywhere server-side; the sync endpoint converts the
  decimal `price` using the venue currency (JPY has no decimals, KWD has three).
- **Overselling**: checkout reserves seats in `checkout_holds` for 35 minutes (the Stripe
  session expires after 31) and counts them against `remaining`. The webhook increments
  `sold` with one atomic `UPDATE`; if that still exceeds capacity the order is kept, flagged
  `oversold` and logged with `!!! OVERSOLD !!!`.
- **Door scanner** (`/scan`, `backend/services/scan.ts`): staff type `STAFF_PIN` once
  (`POST /api/scan/login`, 10 attempts per 15 minutes per address, constant-time comparison) and
  get the cookie `staff_session` (`httpOnly`, `SameSite=Strict`, `Secure` in production, 12
  hours). Its value is `<expiry>.<signature>`, an HMAC-SHA256 keyed with the site's server key
  (`authSecret()` in `backend/access.ts`: `AUTH_SECRET`, or a random key per process on a
  development server) over `staff-session:<expiry>:<PIN>`. The PIN is never the key: a PIN is
  short, and a cookie keyed with it would let whoever copies one find the PIN by trying values
  on their own computer. Changing the PIN or `AUTH_SECRET` ends every staff session, and so
  does restarting a development server that has no `AUTH_SECRET`; staff type the PIN again.
  Without `STAFF_PIN`, or in production without an `AUTH_SECRET` of 32+ characters, the scanner
  is switched off: the page still shows the PIN form, sign-in answers `503 not_configured`
  ("Door scanning is not available yet. Please try again later."), `POST /api/scan` answers
  `401 staff_login_required` whatever cookie is sent, and the server log names the missing
  variable in a line starting `[config] STAFF_PIN` or `[config] AUTH_SECRET`.
- **Map**: `/map` (and `/map/europe`, `/map/americas`, `/map/africa-middle-east`, `/map/asia-pacific`) is an inline SVG
  rendered on the server. The land outline comes from the bundled `world-atlas` 110m dataset,
  projected with `d3-geo` (Equal Earth) in `backend/services/map.ts` and cached per
  process; none of those libraries reach the browser. Markers are plain links. Venues need
  `latitude`/`longitude` (sync fields) to appear; the list under the map shows all of them.
- **Caching**: `/`, `/map...`, `/browse/...` and `/events/[slug]` are static pages revalidated every
  60 s, and immediately by admin sync and by the webhook (event page on every sale, listing
  when a ticket type sells out). Public `GET` API routes send
  `s-maxage=30, stale-while-revalidate=120`. Filters are path segments
  (`/browse/festivals/it/milano/tonight`) so every filtered view is cacheable and needs no
  client JavaScript.

## Deploying to Vercel + Neon

Done on 2026-12-05: the site runs on the owner's Vercel project `neopas` (production address
https://neopas.vercel.app until the domain's DNS is changed), with the Neon database that the
Vercel project has attached (it sets `DATABASE_URL`). The private GitHub copy of the repository
is not connected to Vercel: every deployment is made from this Mac.

To deploy again (after a sprint is committed):

1. From a clean copy of what is committed, never from the working folder with unfinished work:
   `git archive HEAD website | tar -x -C <empty folder>`, copy `website/.vercel/` into it, then
   `npx vercel deploy --prod --yes` in that copy's `website/`. `.vercelignore` keeps the local
   database and every `.env` file out of any upload. The first request after a deploy applies new
   migrations from `database/migrations/`. Never run `npm run seed` against production: the sample
   venues are made up.
2. Publish from the tools side: `python3 tools/pay.py publish --only discover passes` while no
   venue is signed (the full `publish` once venues and events are in `knowledge/`), and
   `python3 tools/devboard.py publish`. They go to `SITE_URL` in the root `.env`
   (https://neopas.com): until the domain points to Vercel, name the address instead
   (`SITE_URL=https://neopas.vercel.app python3 tools/pay.py publish …`,
   `python3 tools/devboard.py publish --site https://neopas.vercel.app`).

Settings online (`python3 tools/deploy.py status` lists them by name, never by value):

- Set with `python3 tools/deploy.py env-push`: `SITE_URL=https://neopas.com`, `ADMIN_TOKEN` (the
  tools' `SITE_ADMIN_TOKEN`), a generated `AUTH_SECRET` (without it Google / Apple sign-in,
  `/development` and the door scanner stay switched off), `APPLE_APP_BUNDLE_ID=com.neopas.tickets`
  for the app's Sign in with Apple, currency, time zone.
- Left out on purpose during the discovery-only launch: every Stripe variable (nothing can be
  bought by mistake), `STAFF_PIN` (the door scanner stays off while there is no ticket to scan),
  the Anthropic and HubSpot keys. `env-push --with NAME` adds one when the owner asks.
- Still to be set by the owner in `website/.env.local` and then pushed: `OWNER_PASSPHRASE` (the
  Development page), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, `APPLE_CLIENT_ID` (sign-in on
  the website), and `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` so that deleting an
  account revokes Apple's tokens. A changed setting takes effect at the next deployment.

The domain: `neopas.com` and `www.neopas.com` are attached to the project. The owner changes the
DNS where the domain's zone is kept (on 2026-12-05 its nameservers were WEDOS': `ns.wedos.com`
and the like): an `A` record for `@` to `216.198.79.1`, and a `CNAME` for `www` to
`1dada34c94669af7.vercel-dns-017.com.`; `npx vercel domains verify neopas.com` shows the
records again and says when they are right.

## Stripe webhook

1. Stripe Dashboard → Developers → Webhooks → add endpoint `https://<site>/api/stripe/webhook`.
2. Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`.
3. Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET`.
4. Locally: `stripe listen --forward-to localhost:3000/api/stripe/webhook` and use the
   secret it prints.

The handler is idempotent on the session id (or PaymentIntent id for Apple Pay). Nothing is
e-mailed: once the order and its tickets are stored it answers 200; only a bad signature (400)
or a failure to store makes Stripe redeliver. Buyers see their QR codes on
`/order/success?session_id=...` right after paying, under `/account/tickets` and in the app
(`GET /api/v1/me/tickets`, matched by `payment_ref`).

Each venue needs a connected account id (`stripe_account`) before its tickets can be sold;
until then checkout refuses with `venue_not_payable`.

## Passes

Off until the agency tools send a `passes` block with `enabled: true` and at least one
priced plan (see `docs/api.md`, Sync fields). Until then `/passes` says they are coming and
no "Pass accepted" mark or filter appears anywhere.

- **Buying**: Stripe Checkout as a plain platform charge (no connected account), metadata
  `{kind: "pass", plan, user_id}`; the webhook creates the pass. Validity = payment time +
  3 / 6 / 12 calendar months. The cap and the price are copied onto the pass.
- **One active pass.** A second checkout is refused. If a second one is paid anyway (two
  checkouts open at once) it is recorded with `needs_refund`, is never usable, and appears in
  `GET /api/admin/passes/summary` for a manual refund in Stripe.
- **Covered venues**: opted in (`pass_accepted`) *and* same currency as the passes.
- **Reserving** takes one of the event's `pass_seats` and one seat of the ticket type the
  venue assigned (`pass_ticket_type`), inside one transaction with row locks, so neither the
  allotment nor the monthly cap can be exceeded by parallel requests. It is stored as an
  order of kind `pass` (amount 0) with one ticket, so "My tickets" and the scanner work
  unchanged.
- **Cap**: per calendar month in the venue's timezone. A partial first or last month gets
  the full cap. A no-show still counts.
- **Cancelling**: until `PASS_CANCEL_HOURS` before doors (from 00:00 of the event day when
  there is no doors time).
- **Venue fee**: `pass_fee_percent` of the pass ticket type's price, fixed when the
  reservation is made and stored on it. Scanning the ticket creates one `pass_entries` row
  with that fee. No scan, no fee.
- **Paying venues is not wired.** `settlePassEntries()` in
  `backend/services/pass-entries.ts` (one transfer per entry, entry id as idempotency
  key) is tested with a fake and called by nothing.
- **Not built**: refunding or revoking a pass (do it in Stripe and in the database by hand),
  renewing, gifting, Wallet passes.
- Holders of a pass can still reserve through the API while pass *sales* are switched off;
  the marks and the button on the website are hidden in that state.

## Early birds

An event can open to a list before everyone else. The agency tools send, per event,
`early_opens_at` and `public_sale_at` and mark one or more ticket types `early_bird` (see
`docs/api.md`, Sync fields); without them an event sells exactly as before.

- **Phases**, from the clock (`shared/sale.ts`): *upcoming* (before `early_opens_at`: nothing
  can be bought), *early* (until `public_sale_at`: only early-bird ticket types, only for
  accounts on the event's early-bird list or holding a pass that is valid now), *public*
  (everything, everyone who may buy).
- **One gate.** `assertOnSaleNow()` in `backend/services/checkout.ts`, called by
  `prepareOrder()` before any seat is held, so the Stripe Checkout page and Apple Pay obey
  the same rule; pass reservations call it too (a pass place is a seat of the pass ticket
  type, so before the public sale it exists only if that type is an early-bird type).
  Refusals are `not_on_sale_yet` (409) and `early_access_only` (403).
- **The list**: `early_bird_signups`, one row per account and event
  (`backend/services/early-birds.ts`). Joining needs an account that may buy, costs nothing
  and promises no seat; it is possible until the public sale starts, and leaving always is.
  Nobody can see who or how many are on a list.
- **Commission**: a ticket type can carry its own `commission_percent`; otherwise the venue's
  applies. Same formula and cap as before.
- **Pages**: `/early-birds` and a section on the home page list the festivals whose early
  access is announced or open (`GET /api/v1/early-birds`). The event page says which phase
  it is, offers "Join the early-bird list", marks early-bird ticket types and shows "On sale
  from ..." instead of a seat count for a type that cannot be bought yet. The catalogue
  answers are the same for everyone and cached; whether *this* visitor is on a list loads in
  the browser (`GET /api/v1/me/early-birds`). The page follows the browser's clock between
  two refreshes; the server's clock decides.
- **Not built**: a reminder when early birds open (the site sends no e-mail; in-app
  notifications are not built), a cap on list size, per-person purchase limits beyond the
  usual 10 per order.

## Taste profile and crowd

- **Profile**: optional answers on the account (`users.genres`, `age_group`, `night_types`,
  `cities`): music, age group, kind of night, cities. Asked once on one skippable screen
  after an account is confirmed (`/account/taste`, reached from `/account/complete`) and editable under "Your taste" on `/account`. The choices are the
  catalogue's own genres and cities (`GET /api/v1/filters`). `backend/services/profile.ts`.
- **Never a condition.** Nothing in checkout, passes or the early-bird list reads the
  profile. It only feeds suggestions and the crowd summary below, and it is deleted with the
  account.
- **Suggestions**: `GET /api/v1/me/recommendations` returns the upcoming events that match on
  genre, city, kind of night or age, with the reasons. The home page shows them as "For you"
  and event rows get a "Matches your taste" mark; both load in the browser, so listing pages
  stay static and identical for everyone.
- **Crowd** (`Event.audience`, `backend/services/audience.ts`): what the organiser says
  about who comes (`audience_age`, `audience_style` from the sync), replaced by the buyers'
  own answers once there are enough. Each figure needs its own 20 answers
  (`CROWD_MIN_BUYERS`): the most common age group is shown only if at least 20 buyers of
  the event gave one, the two most common genres only if at least 20 chose a genre. A buyer
  is an account with a paid ticket order, counted once. Aggregated in SQL; no count, share
  or name leaves the database. The event page shows it as "Crowd", for information only.
- **What the answers are used for** is said in one sentence on the form
  (`taste.intro` in `frontend/messages.ts`). If the profile is ever used for anything else
  (targeting offers, for instance), change that sentence and the privacy notice first.

## Discover

Events that are not sold here, shown for information: `/discover`, `/discover/[slug]`, a
section on the home page, hollow markers on the map and `GET /api/v1/discover`. They come
from the `discover` array of the admin sync (the array is the complete list) and live in
their own table, `discover_listings`, which nothing in checkout, passes, tickets or the
scanner reads. Each page shows name, dates, place, genres, "Not sold here. Tickets on the
official site." and one outbound link (`https` only, `target="_blank"`,
`rel="noopener noreferrer nofollow"`). The site never fetches or redirects to that address.
A listing disappears the day after its last day (UTC). The region filter goes by
coordinates: `shared/regions.ts` puts every coordinate in exactly one of Europe,
Americas, Africa & Middle East and Asia-Pacific (Turkey and the Caucasus count as Middle
East, Russia is split at 60°E, Cyprus and the Greek and Spanish islands are Europe). A
listing without coordinates is found under "Everywhere" and its country only. The maps
themselves are frames and show whatever lies inside them, so a marker near an edge can
appear on two maps.

## Accounts and access

Who may do what is decided in one file, `backend/access.ts`:

- **Browsing is public** (and stays statically cached). Set `REQUIRE_LOGIN_TO_BROWSE=true`
  and `proxy.ts` sends everyone without a signed pass to `/login` (API calls get 401),
  except the paths listed in `ACCESS.alwaysPublic` (sign-in, sign-up, `/legal`, unsubscribe,
  the Stripe webhook, admin sync, the staff scanner with its own PIN, the owner's Development
  page with its own passphrase).
- **Buying needs an account** with a verified e-mail (Apple and Google provide one) and a
  confirmed legal age (`ACCESS.buying`). `/api/checkout` and `/api/v1/checkout` answer 401 `auth_required`
  otherwise. Signed out, nothing looks purchasable: the event page lists ticket types and
  prices as plain text with "Create an account or sign in to buy tickets" (both buttons come
  back to the same page); the same goes for the voice confirmation, pass plans and "Reserve
  with pass". A signed-in visitor who is unverified or has not confirmed their age is told
  which and where to fix it. The pages stay static: a client hook asks `/api/v1/me` only
  when the `signed_in` cookie is present. Checkout passes
  the account e-mail to Stripe and the webhook attaches the order to the account
  (`orders.user_id`), which is what `/account/tickets` lists.

How accounts work:

- **Two ways in, no e-mail**: since 2026-12-05 accounts exist only through Apple or Google
  on the website and Sign in with Apple in the iPhone app (`POST /api/v1/auth/apple`). There
  are no passwords, confirmation codes or reset links, and the site sends no e-mail of any
  kind: the ticket is the QR code on the order page, under My tickets and in the app.
  `/verify`, `/forgot` and `/reset` (links in old e-mails) redirect to `/login`
  (`next.config.ts`); the app's old e-mail routes answer 410 `email_accounts_closed`.
- **Providers**: `openid-client` validates the ID tokens; state, nonce and PKCE on every round
  trip. Which buttons show is decided by `offeredProviders()` in `backend/integrations/oauth.ts`:
  in production only providers whose variables are set (none set: the page says sign-in is not
  available yet); elsewhere both, and one without credentials leads to `/login/unavailable`
  ("Google sign-in is not connected yet"). The logos are inline SVG.
- **First sign-in** creates the account, already verified by the provider, and asks once for
  the 18+ confirmation (`/account/complete`, `POST /api/v1/me/complete`). A provider identity
  with a *verified* e-mail is linked to the existing account with that e-mail: that is how an
  account made with e-mail + password before they closed gets back in, with its tickets. A
  never-verified password account loses its password when that happens. Old password hashes
  stay in the database (no destructive migration) but sign nobody in.
- **Development sign-in**: `POST /api/v1/auth/dev` creates a verified, age-confirmed account
  with a bearer session for the app's automated UI tests. It answers 404 in production.
- **Sessions**: 32 random bytes, stored only as a SHA-256 hash, 30 days. Web: `httpOnly`,
  `SameSite=Lax`, `Secure` + `__Host-` prefix in production. API clients: the same token as
  `Authorization: Bearer`. New token on every sign-in; signing out deletes the row.
- **CSRF**: every form post and every cookie-authenticated write must carry an `Origin` (or
  `Referer`) of this site; `SITE_URL` must therefore be the address visitors use.
- **Rate limits** (table `rate_limits`): Sign in with Apple from the app 20 / 15 min per
  address, account deletion 10 / 15 min per account.
- **Marketing consent**: there is no marketing e-mail, so the site no longer asks for it (an
  old app build may still send `marketing_opt_in`: ignored). The recorded choice of older
  accounts stays in `users.marketing_opt_in`; nothing is sent to HubSpot except an opt-out
  when an account is deleted (and from unsubscribe links already sent).
- **Deleting an account** needs only a confirmation box. It removes the user, sessions and
  linked identities and blanks the user link and e-mail on its orders (rows are kept for the
  books; issued tickets still scan).
- The header's "Sign in / Account" link is a small client component reading a non-secret
  `signed_in` cookie, so public pages do not become per-user.

## Development board

`/development` is the owner's internal page: what is waiting on them, what is next, the roadmap,
releases, milestones, finished sprints, open issues, decisions, how the system works and the team
of agents. It exists on the website only: no page links to it, nothing under `/api/v1` carries it,
the iPhone app knows nothing about it, and it tells search engines not to index or follow it.

- **Content**: nothing is typed on the site. The agency tools build one JSON snapshot from the
  repository and git and publish it with `python3 tools/devboard.py publish`
  (`POST /api/admin/devboard`, see `docs/api.md`). The site keeps only the latest one, whole, in
  the one-row table `dev_board`. Its shape is `DevBoardSnapshot` in `shared/types.ts`. Before the
  first publish the page says so and names the command.
- **Gate** (`backend/services/devboard.ts`, modelled on the door scanner's PIN): `OWNER_PASSPHRASE`,
  at least 12 characters, is the only thing that opens the page (not the staff PIN, not the admin
  token). The form posts to `/api/development/login`: 10 attempts per 15 minutes per address,
  constant-time comparison, then an `httpOnly`, `SameSite=Strict` cookie (`Secure` with the
  `__Host-` prefix in production) holding a token valid 12 hours. "Sign out"
  (`/api/development/logout`) makes that browser forget the cookie.
- **The cookie** is `<expiry>.<signature>`, the signature being an HMAC-SHA256 keyed with the
  site's server key (`authSecret()` in `backend/access.ts`: `AUTH_SECRET`, or a random key per
  process on a development server) over `owner-session:<expiry>:<passphrase>`. The key only
  signs: it opens nothing, and a cookie that leaks cannot be used to guess the passphrase without
  the key. Changing the passphrase or `AUTH_SECRET` ends every session; on a development server
  without `AUTH_SECRET` so does restarting it.
- **Not set up**: there is no way in without a passphrase, anywhere. With `OWNER_PASSPHRASE` unset
  or shorter than 12 characters, or in production without an `AUTH_SECRET` of 32+ characters, the
  page shows one line, "This page is not set up.", and nothing of the snapshot, and sign-in
  answers `?error=not_configured`. A development server is no exception (it listens on the whole
  local network). The visitor is not told what is missing: the server log is, on every such
  request, in a line starting `[config] /development is not set up:` that names the variable.
  To set it up:
  1. Generate a passphrase, do not invent one: `openssl rand -base64 18`.
  2. On this Mac the owner puts it in `website/.env.local` as `OWNER_PASSPHRASE=...` (agents do
     not read or write that file) and reloads the page, restarting `npm run dev` if it still says
     "not set up"; on Vercel it goes in the project's environment variables, next to
     `AUTH_SECRET`, followed by a redeploy.
  3. Keep it in a password manager. It is asked again every 12 hours.
- **What is shown**: the sections present in the snapshot, in a fixed order, with an index at the
  top. Every text in the snapshot is written by agents and printed as plain text, never as HTML;
  only the `https://` entries of a `links` list become links (new tab, `rel="noopener noreferrer"`).
  Unknown fields are ignored. An entry without a required field of the agreed shape is left out,
  and both the page and the publish answer (`skipped`) say how many were.
- **Order**: Next up shows its first three; the roadmap is grouped Now, Next, Later with done
  items last in each; issues are open first by severity, closed ones folded away; decisions are
  newest first; the header figures (`totals`) are alphabetical, because `jsonb` does not keep the
  order they were written in. Everything else is shown as written.
- **Good to know**: the cookie is `SameSite=Strict`, so arriving at `/development` from a link on
  another site or in another app shows the passphrase form even when signed in; reload, or open
  the address directly. The rendered page is never cached or prerendered (`force-dynamic`).
- **Not built**: a history of snapshots, editing anything on the site.

## Known limitations

- Accounts: the browse-gate pass is a signed cookie valid for the session's lifetime and is
  not revoked server-side (it only unlocks public pages; buying and account pages always
  check the session in the database). No e-mail change, no "sign out other devices" button.
  `/legal/terms` and `/legal/privacy` are DRAFT placeholders with headings only; the owner
  must write them with legal advice before launch.
- Passes: venue payouts are not wired, refunds are manual (see Passes).

- Commission (`application_fee_amount`) is fixed when the session is created, from the list
  price. A promotion code lowers what the buyer pays but not the fee, so discounts come out
  of the venue's share, and a discount larger than the venue's share makes Stripe reject the
  payment. Keep promo codes below `100 - commission_percent` percent.
- No refunds or ticket transfers.
- Seat holds make overselling unlikely, not impossible (for example a venue lowering
  capacity mid-sale); the `oversold` flag is the backstop.
- Speech recognition depends on the browser (Chrome, Safari); elsewhere the voice panel
  shows a text box.
- The Apple app-site-association file is a placeholder with a TODO app id.
