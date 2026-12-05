# Plugging in a native iOS app

Nothing here is built yet. This note records how a SwiftUI app would sit on top of the site
without the site having to change shape. The contract is `docs/api.md`.

## Networking and models

- `URLSession` with `async/await` against `/api/v1/*`. No auth is needed for the public
  routes; buying and "my tickets" need a session (next section).
- One generic envelope: `struct Envelope<T: Decodable>: Decodable { let data: T; let pagination: Pagination? }`
  and `struct APIError: Decodable { let error: ErrorBody }` with `code` and `message`.
  Decode `APIError` on any non-2xx status and switch on `error.code`
  (`not_enough_tickets`, `event_past`, `venue_not_payable`, ...).
- `Codable` structs mirroring `Event`, `Venue`, `TicketType`, `Money` field for field
  (use `keyDecodingStrategy = .convertFromSnakeCase`). `starts_at` decodes with
  `.iso8601`; `date` / `end_date` are plain `YYYY-MM-DD` strings in the venue's timezone, so
  keep them as strings or parse them with the venue's `timezone`, never the device's.
- `Money.amount` is integer minor units: format with `NumberFormatter` (`.currency`,
  `currencyCode` uppercased) after dividing by the currency's exponent
  (`Locale.Currency` / `NumberFormatter.maximumFractionDigits` gives it).
- Lists: pass `pagination.next_cursor` back as `cursor` until `has_more` is false.
  `GET /api/v1/filters` feeds the type / country / city pickers.

## Accounts

- E-mail + password works today: `POST /api/v1/auth/signup`, then `POST /api/v1/auth/login`
  returns a session `token`. Store it in the Keychain, send it as
  `Authorization: Bearer <token>`, call `POST /api/v1/auth/logout` on sign-out, and treat any
  `401 auth_required` as "token gone, show sign-in". `GET /api/v1/me` and
  `GET /api/v1/me/tickets` use the same token. Verification and password reset happen on the
  website; open those links in `ASWebAuthenticationSession` / Safari.
- Native Sign in with Apple (`ASAuthorizationAppleIDProvider`) and Google Sign-In produce an
  **identity token** (a signed JWT) on the device. The plan is a future
  `POST /api/v1/auth/oauth` taking `{ "provider": "apple" | "google", "id_token": "...",
  "nonce": "..." }`: the server validates the token against the provider's keys (issuer,
  signature, expiry, nonce, and an audience equal to the *app's* client id, which differs
  from the website's Services ID, so it will need its own variables) and then runs the same
  linking logic the website uses (`signInWithIdentity` in `backend/services/auth.ts`),
  returning the same `Session`. Not built yet; nothing in the data model has to change for it.
- App Store rule to remember: an app that offers Google sign-in must also offer Sign in with
  Apple, and must offer account deletion in-app (today: link to `/account`).

## Map

`venue.location` (`latitude`, `longitude`, nullable) is on every event's venue. A MapKit
`Map` can place one `Annotation` per distinct venue from `GET /api/v1/events` using
`CLLocationCoordinate2D(latitude:longitude:)`; skip venues whose `location` is null and keep
them in the list view. The website's `/map` is a server-rendered SVG and has no separate API.

`GET /api/v1/discover` adds listings that are not sold here. Give them a second, visibly
different annotation style (the website uses a hollow marker and the legend "Tickets on the
official site"), and a detail screen with name, dates, place, genres, the line "Not sold
here. Tickets on the official site." and one button that opens `official_url` in
`SFSafariViewController` or the system browser. No buy button, price or pass mark there.
The `region` filter (`europe`, `americas`, `africa-middle-east`, `asia-pacific`) is computed
server-side from coordinates; do not re-derive it in the app.
Treat every field as third-party text: show it as plain text, and open the URL only if its
scheme is `https`.

## Payments: PaymentSheet with Apple Pay

The web flow redirects to Stripe Checkout, which is wrong inside an app. The app should use
Stripe's `PaymentSheet` with Apple Pay enabled. That needs one new endpoint on the site:

- `POST /api/v1/payment-intent` (to be built): same request body as `/api/v1/checkout`, same
  refusals and the same seat hold. It creates a PaymentIntent as a destination charge
  (`application_fee_amount`, `transfer_data.destination`, same metadata as today) and returns
  `{ data: { client_secret, publishable_key, merchant_display_name, amount: Money, expires_at } }`.
- The webhook then also handles `payment_intent.succeeded` for intents created this way,
  through the existing fulfilment function (keyed on the intent id instead of a session id).
- Apple Pay needs the merchant id registered in Stripe and the Apple Pay capability in the
  app. Tickets for real-world events are not digital goods, so In-App Purchase is not
  required.

The legal-age confirmation and the marketing choice belong to the account (collected at
sign-up), so the order screen only needs an extra `age_confirmed` control for events whose
`min_age` is above 18, exactly as on the web.

## Voice buying

- `SFSpeechRecognizer` + `AVAudioEngine` (Speech framework) for on-device transcription;
  ask for microphone and speech-recognition permission at first use.
- Send the final transcript to `POST /api/v1/voice-order` with the running `history` and
  `TimeZone.current.identifier` as `timezone`.
- Speak `summary` / `question` / `message` with `AVSpeechSynthesizer` and show the same text.
- On `match`, render the order from `details` and require a tap on Pay (PaymentSheet). The
  model's answer must never start a payment on its own: the voice endpoint cannot create a
  checkout, and `/api/v1/checkout` needs the user's session.

## Passes

- Offer: `GET /api/v1/passes`. Show plans only when `enabled`; a plan with `price: null`
  is "coming".
- Buying: `POST /api/v1/passes/checkout` returns a Stripe Checkout URL (open it in
  `ASWebAuthenticationSession` / `SFSafariViewController`), then poll `GET /api/v1/me/pass`
  until it is non-null. Check App Store rule 3.1 before shipping this: a pass is used for
  real-world entry, which is the case for paying outside in-app purchase, but that is the
  owner's call with Apple, not something this API decides.
- Reserving: show "Reserve with pass" when `event.pass.accepted && event.pass.seats_remaining > 0`
  and the user has a pass; `POST /api/v1/events/{slug}/pass-reservation`, map the error
  codes in `docs/api.md` to messages. `DELETE` cancels while `cancellable` is true.
- The reservation's `ticket_code` is a normal ticket: same QR, same scanner.
- Show `usage` ("2 of 4 used in March") from `GET /api/v1/me/pass`.

## Tickets in Wallet

- Each ticket is a random code; the QR content is the code itself, so the door scanner
  needs no change.
- Wallet passes (`PKPass`, style `eventTicket`, barcode format `PKBarcodeFormatQR`, message
  = the ticket code) must be signed server-side with a Pass Type ID certificate. That is a
  second endpoint to add later, for example `GET /api/v1/orders/{session_or_intent_id}/passes`
  returning a `.pkpasses` bundle, presented with `PKAddPassesViewController`.
- A membership pass (the 3 / 6 / 12 month product) would be a second Wallet pass, style
  `storeCard` or `generic`, showing the validity dates and this month's remaining entries,
  updated through the Wallet web service (`webServiceURL` + push) when `usage` changes. Not
  built. It is a card to show, not the entry ticket: the door still scans the reservation's
  `ticket_code`.
- Until then the app can list tickets by loading the order (a future
  `GET /api/v1/orders/{id}`) and drawing the QR with `CIFilter.qrCodeGenerator`.

## Universal Links

- `public/.well-known/apple-app-site-association` is served as JSON and already scopes
  `/events/*`. Replace the placeholder `appIDs` entry (`TODO_TEAM_ID.TODO.bundle.identifier`)
  with `<Team ID>.<bundle id>`.
- In the app: Associated Domains capability with `applinks:<site host>`, then handle
  `onOpenURL` / `NSUserActivityTypeBrowsingWeb`, take the slug from `/events/{slug}` and
  load `GET /api/v1/events/{slug}`. Keep `?campaign=` / `?utm_campaign=` from the link and
  pass it as `campaign` at checkout so attribution keeps working.

## What the app should not use

`/api/admin/*`, `/api/stripe/webhook`, `/api/scan*` and the unversioned aliases
(`/api/events`, `/api/checkout`, `/api/voice-order`) are for the agency tooling and the web
door scanner; they may change without a version bump.
