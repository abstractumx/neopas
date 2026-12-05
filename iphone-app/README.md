# NEOPAS for iPhone

Native SwiftUI app for the ticket site in `../website`. Everything comes from the site's JSON API (`/api/v1`, described in `../website/shared/contract.ts`), so the
site must be running and reachable from the phone. The app keeps its own copy of the person's
purchases, tickets and pass in Core Data (see "The phone's database").

Needs Xcode 16 or newer and iOS 17 or newer. One package, fetched by Xcode on first open:
Stripe's iOS library (`StripeApplePay`), used only for Apple Pay.

## Install it on your iPhone

1. Start the site on the Mac (`npm run dev -- -p 3100` in `../website`). Mac and iPhone must be on
   the same Wi-Fi.
2. Open `Neopas.xcodeproj` in Xcode.
3. Click **Neopas** (blue icon, top of the left column) → target **Neopas** →
   **Signing & Capabilities**: choose your **Team** and change **Bundle Identifier** to one of
   your own, for example `com.neopas.tickets`.
4. Connect the iPhone with a cable, unlock it, tap **Trust**. On the iPhone turn on
   **Settings → Privacy & Security → Developer Mode** (it restarts once).
5. Pick the iPhone in the device menu at the top of Xcode and press **Run** (▶).
6. On first launch iOS asks to "find devices on local networks": allow it, the app needs it to
   reach the Mac.

If the app says it cannot reach the site: open the **Account** tab and under
**Server (test builds)** type the Mac's address, for example `http://192.168.1.20:3100`
(System Settings → Wi-Fi → Details shows the Mac's IP address). Empty means the built-in
address, `http://<this Mac's name>.local:3100`, set in the target's build setting `API_BASE_URL`.

## What is in the app

| Tab | What it does |
|---|---|
| Events | Events on sale and, under **Worldwide**, festivals and clubs we do not sell (name, dates, place, a link to the official site); filters (tonight, clubs, festivals), **search** (name, city, country, music), **Saved** (the bookmark at the top), **Early birds** (festivals with an early sale), **For you** (events that match the person's taste), event page with "The crowd", buying with Apple Pay or by card |
| Map | Venues on sale and information-only festivals on Apple Maps |
| Passes | Plans, buying a pass, your pass, monthly use, cancelling a reservation |
| Tickets | QR codes of bought tickets, also without a connection; live entry code for pass reservations |
| Account | Sign in with Apple (with Hide My Email), the only way in; the optional taste questions once the account is ready, then **My taste**; sign out; delete the account |

Payment is by Apple Pay (see below) or on Stripe's page inside the app (the system browser
view): the app never sees card details. Pass entry codes are live: fetched at the door, valid for under a minute, hidden from
screenshots and screen recordings (`Features/Tickets/EntryCodeView.swift`).

Sign in with Apple needs the site to know the app's bundle identifier: `APPLE_APP_BUNDLE_ID` in
`../website/.env.local` must equal the Bundle Identifier chosen in Xcode.

Not in the app yet: Google sign-in, voice buying, the door scanner, push
notifications. The account is deleted inside the app (Account → Delete my account); "My account on
the website" opens the site for the rest.

## Search and saved events

The search field on the Events tab looks through the events on sale and the worldwide listings:
name, city, country, music, and for events on sale also the venue and the line-up. Every word typed
has to appear somewhere; case and accents do not matter ("techno italy" finds techno events in Italy).

An event or a listing is saved with the bookmark on its page, or by swiping its row. The bookmark
at the top of the Events tab shows only the saved ones. Saved events are kept on the phone and
nowhere else (`Core/Storage/SavedStore.swift`, in the app's settings): they are never sent to the
site, they work signed out, and they are forgotten when the account is deleted in the app.

## Taste and early birds

**Taste** (`Features/Account/TasteView.swift`): once an account is confirmed (and of age), the
Account screen asks four optional questions: music genres, age group (18–24, 25–34, 35–44, 45+;
never a date of birth), clubs and/or festivals, cities. Choices come from `GET /api/v1/filters`.
"Save" sends `PUT /api/v1/me/profile`; "Not now" skips it on this phone. Account → My taste
changes it later. The answers only order suggestions (`GET /api/v1/me/recommendations`): the
"For you" section and the "Matches your music…" line on events. They never limit what can be bought.

**The crowd** (event page): what the organiser says about the audience (age range, style), or,
once enough buyers have a profile, their largest age group and favourite genres. Never counts or
names. Comes with the event (`EventDTO.audience`).

**Early birds** (`Features/Events/EarlyBirdsView.swift`, event page): festivals with an early sale
(`GET /api/v1/early-birds`). People on a festival's list, and pass holders, buy its early-bird
tickets between `opens_at` and `public_sale_at`; everyone buys what is left after that. The event
page shows both times in the venue's time zone and "Join the early-bird list" /
"Leave the list" (`POST` / `DELETE /api/v1/events/{slug}/early-bird`). The site enforces the rules
at checkout; the app only shows them.

All of this is optional in the JSON: a site without these fields still works with the app.

## Apple Pay

The Apple Pay button appears on the event page only when the site says Apple Pay is set up
(`GET /api/v1/payments`) and the iPhone can pay. Until then the app shows the card button alone.
How a payment runs: the app asks the site for an order (`POST /api/v1/checkout/apple-pay`), the
site holds the seats and creates the payment at Stripe, the app shows Apple's sheet, Stripe
confirms, and the site issues the tickets when Stripe's webhook reports the money arrived.
Code: `Core/Payments/ApplePay.swift`, button in `Features/Events/EventDetailView.swift`.

To switch it on (once):

1. Stripe: an account with Connect. In `../website/.env.local` set `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`. The webhook endpoint
   (`/api/stripe/webhook`) must also receive `payment_intent.succeeded` and
   `payment_intent.canceled`.
2. Apple Developer → Identifiers → Merchant IDs: create one, for example
   `merchant.com.neopas.tickets`. A Merchant ID cannot be deleted or renamed, so choose the
   name after the brand name is final.
3. Stripe Dashboard → Settings → Payment methods → Apple Pay → add an iOS certificate: download
   Stripe's request file (.certSigningRequest), upload it under the Merchant ID at Apple
   ("Apple Pay Payment Processing Certificate"), download the certificate Apple returns and
   upload it to Stripe.
4. `../website/.env.local`: `APPLE_PAY_MERCHANT_ID=<the Merchant ID>`, `APPLE_PAY_COUNTRY=` the
   country of the Stripe account (default `IT`). Restart the site.
5. Xcode → target Neopas → Signing & Capabilities → **+ Capability → Apple Pay**, tick the
   Merchant ID. Run again on the iPhone.

Test with Stripe test keys: the Apple Pay sheet works with a real card in Wallet and Stripe does
not charge it in test mode. The simulator can show the sheet but not complete a Stripe payment.

## The phone's database (Core Data and CloudKit)

`Core/Storage/LocalStore.swift` keeps three tables in Core Data on the phone: **Purchase** (order,
amount, event), **Ticket** (code, status, order) and **Pass** (plan, validity, monthly use,
reservations). Each row carries the account it belongs to; a different account on the same
phone never sees it. The Tickets and Passes tabs read it first, so bought tickets and their QR
codes open with no connection, then replace it with what the site returns.

It is a copy, on purpose. The site's database stays the record of what was paid and what is
valid, because the website, Stripe and the door scanner all need it and cannot read a phone or
an iCloud account. A row changed or added on a phone therefore lets nobody in. Pass entry codes
are never stored: they are fetched live at the door.

CloudKit sync to the person's private iCloud (their other Apple devices, and a restore on a new
phone) is built in but off until an iCloud container exists:

1. Xcode → target Neopas → Signing & Capabilities → **+ Capability → iCloud**, tick
   **CloudKit**, press **+** under Containers and name it, for example
   `iCloud.com.neopas.tickets`. A container cannot be deleted or renamed afterwards.
2. **+ Capability → Push Notifications** and **+ Capability → Background Modes → Remote
   notifications** (how iCloud tells the app that data changed).
3. Build Settings → search `CLOUDKIT_CONTAINER` → enter the same container name. Run.
4. Before the App Store: CloudKit Console → the container → **Deploy Schema Changes** to
   Production.

With `CLOUDKIT_CONTAINER` empty the data stays on the phone only.

## Folder tree

```
Neopas.xcodeproj     the Xcode project (every file under Neopas/ is included automatically)
Config/              Info.plist (server address, local-network exception), entitlements
Neopas/
  App/               NeopasApp.swift: entry point and the five tabs
  Features/          one folder per tab: Events, Map, Passes, Tickets, Account
  Core/
    Networking/      APIClient (the only code that talks to the site), Models/ (the API's shapes by subject)
    Session/         AppSession (who is signed in), Keychain (token storage)
    Storage/         LocalStore (Core Data, optional CloudKit sync), SavedStore (saved events, on the phone only)
    Payments/        ApplePay (the Apple Pay sheet)
  DesignSystem/      Components (buttons, notices), Formatters (money, dates, QR), SafariView
  Resources/         Assets.xcassets: app icon and accent colour
NeopasUITests/       automated walk-through: browse, Apple-only sign-in, reach payment, early birds, the personal pass QR,
                     deleting the account, the map, saved events and search, every tab
```

The app uses Apple's standard components throughout: system lists and forms, SF Symbols, system
fonts with Dynamic Type, standard navigation and tab bars, light and dark appearance.

Run the walk-through with the site running: Xcode → Product → Test, or
`xcodebuild test -project Neopas.xcodeproj -scheme Neopas -destination 'platform=iOS Simulator,name=iPhone 17 Pro'`.

## Before the App Store

- The Release build setting `API_BASE_URL` is `https://neopas.com`; change it there if the site's address changes.
- Replace the placeholder name NEOPAS, the icon and the bundle identifier.
- Apple's rules: an app that sells passes must be checked against the in-app purchase rules;
  offering Google sign-in requires Sign in with Apple; account deletion must be reachable in-app.
