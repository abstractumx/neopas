---
name: audience-engagement
description: Techniques for writing emails, event pages and social posts that get nightlife and festival audiences to open, click and buy, without misleading them. Use when writing or reviewing any campaign message, subject line, event description or re-engagement sequence.
---
# Audience engagement

People buy a night out for the music, the people and the place. Every message answers three things fast: what, when and where, and why this one.

## Message anatomy
- Subject (under 45 characters): the event's strongest true fact. Artist or venue, plus date or city. "Fri 16 Jan: DJ One all night at Example Club" beats "Don't miss out!".
- First line: completes the subject, never repeats it.
- One idea per email and one button. The button says what happens: "Get tickets from 12 EUR".
- Practical line near the button: date, doors, city, minimum age, price from.
- Footer: unsubscribe link (`{{unsubscribe_url}}`) and postal address (added by the tool).

## What moves people, and how to use it truthfully
- Specificity: names, times, the room, the sound system. Vague hype reads as spam.
- Real scarcity only: "Early bird ends Sunday" when the event file or promo code says so; "last 40 tickets" only when `pay.py payments` and capacity show it.
- Belonging: write to the segment. Past attendees of the venue: "You were at the opening night". New contacts: explain the venue in one line.
- Social proof with numbers we have: "600 of you have tickets". Never invented reviews or quotes.
- Timing: club nights sell in the last 72 hours, so the reminder two days before matters most. Festivals sell on announcement, at each price step, and on line-up news; travelling buyers need six weeks or more.
- Send time: late afternoon on weekdays for weekend nights. With no open tracking yet, judge by sales in the 24 hours after each send.

## Sequences
- Club night: announce (10-14 days before), reminder with one new detail (2-3 days before), day-of only to people who clicked or bought before for that venue, thank-you with the next date (day after).
- Festival: announce, each price-step deadline (one email each, 3-4 days before it ends), line-up news, travel and practical info to buyers, last tickets only if true.
- Re-engagement (bought once, silent for 90 days): one email naming what they attended and one relevant upcoming event. No discount in the first message. If no purchase after two attempts, stop mailing them about that venue.
- Never more than two emails a week to one person (enforced by `tools/mail.py`).

## Testing
One variable at a time, usually the subject. Split the audience with two `--where` filters or by sending to half first, wait 24 hours, compare ticket sales with `pay.py payments`, write the result in `campaigns/<id>/results.md`. Under about 200 recipients per half the difference is noise: say so rather than declare a winner.

## Never
- Fake urgency, countdowns that reset, "only today" offers that repeat.
- Line-ups, prices or capacities that are not in `knowledge/events/`.
- Anything aimed at or attractive to minors; glorifying drunkenness or drugs.
- A real venue, festival or artist name without `reseller_agreement: yes` on the venue file.
- Discounts above the cap, or a discount as the first answer to slow sales.
