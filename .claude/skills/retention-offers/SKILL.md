---
name: retention-offers
description: How to bring past buyers back with exclusive, adaptive offers: segments from purchase history and taste, the offer ladder (perks before discounts), personal single-use coupons within our commission, timing, honesty and measurement. Use when planning retention, win-back or loyalty offers, or deciding which coupon (if any) a customer gets.
---
# Retention offers and adaptive coupons

The cheapest ticket we sell is the second one to someone who already came. The aim is more
nights per person per year, not more discounts: a coupon is the last step of the ladder, not the
first, and most good customers never need one.

Ideas adapted from public skills (Corey Haines' marketingskills; finsilabs' win-back-reactivation
and customer-segmentation; Rebecca Rae Barton's retention-churn-prevention), rewritten for
nightlife tickets and for our rules. Where they mention Klaviyo, Shopify, e-mail, SMS or ad
audiences, none of that applies here: we send no e-mail (CLAUDE.md rule 6).

## Who may get an offer
- People who bought from us before (site database) and **opted in to marketing** with confirmed
  legal age. Nobody else is profiled or sent offers.
- Only for venues with `reseller_agreement: yes` and events on sale.
- Not someone who already has a ticket for that event, nor someone with an active offer, nor
  someone who had one in the last 60 days (cooldown).

## Segments (from purchase history and the taste profile)
| Segment | Rule of thumb | First move |
|---|---|---|
| New | 1 purchase, event was in the last 30 days | Thank-you plus the venue's next date or a similar night (same genre/city). No discount. |
| Regular | 3+ nights in 6 months | Early access, the early-bird list for festivals, a perk the venue offers. Rarely a discount. |
| Venue-loyal | 3+ nights at the same venue | First to know that venue's next date; offer only on that venue. |
| Lapsing | No purchase for twice their usual gap (clubs: 90 days at most; festivals: since the same festival last year) | Reminder of what is coming that fits their taste; small coupon only if that did not work. |
| Lost | Over 12 months | One message with the best-fitting upcoming event, then stop. |
| Festival-goer | Bought a festival before | The next edition's early-bird list as soon as it exists. |

Taste (`genres`, `cities`, `night_types`, age group) chooses **which** event to offer, never
whether someone deserves a better price. Never infer anything sensitive (health, religion,
politics, sexuality) from what people buy.

## The offer ladder
1. Information that fits: the right event, said well (no discount).
2. Access: early-bird list, first to know, reserved time window (no discount).
3. Small personal coupon: 5-10 %.
4. Larger coupon only for high-value lapsing customers, still within the cap below.

## Coupon rules
- **Personal and single use**: tied to one account, one use, shown in the person's account on the
  site and in the app. Not a public code; it cannot be shared or posted.
- **Who pays (owner's decision)**: the discount comes out of our commission first. Above our
  commission, only up to the share the venue agreed in writing (`promo_cofunding_percent` in its
  venue file; absent means 0). So the coupon's maximum is
  `min(guardrail max_discount_percent, our commission on that ticket type + venue co-funding)`.
  Example: commission 10 %, no co-funding, cap 15 % → at most 10 %.
- Scope: one event, or one venue's events, or any event; always with an expiry date before the
  event (7-21 days is typical). Early-bird ticket types can be excluded if the brief says so.
- One active coupon per person. Cancel it if the person buys without it.
- Track the cost: discounts given against commission earned from people who used one.

## Honesty
- "Exclusive" only when the offer really goes to a defined group and not to everyone.
- An expiry date is real and stated once; no fake countdowns, no "last chance" unless it is the
  final message before a real expiry.
- Never pair an offer with scarcity we cannot show, or with drinks.
- The limit of two personal marketing messages per person per week (CLAUDE.md rule 5) counts
  offers like any other message.

## Measure
- Hold back about 10 % of each segment (no offer) to see what the offer really added.
- Report per segment: offers made, used, extra tickets compared with the held-back group,
  discount cost, commission earned. Use purchases, not views of the offer.

## Where things go
- Proposal and results: `campaigns/<id>/offers.md` (segment, size, offer, cap check, dates, control group).
- Messages: written by the copywriter (`campaigns/<id>/offer-messages.md`) and shown in the
  person's account on the site and in the app; by in-app notification once that exists. Never by
  e-mail. A public promo for everyone is a normal campaign (social posts, event page), not an offer.
- Until the site supports personal coupons (see the loyalty-manager agent), do not create shared
  Stripe promo codes for loyalty offers: a code typed on Stripe's page today takes the whole
  discount out of the venue's money.
