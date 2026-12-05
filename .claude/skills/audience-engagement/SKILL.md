---
name: audience-engagement
description: Techniques for writing social posts, event pages, flyer copy and personal offers that get nightlife and festival audiences to stop, tap and buy, without misleading them. Use when writing or reviewing any campaign message, caption, event description or re-engagement offer.
---
# Audience engagement

People buy a night out for the music, the people and the place. Every message answers three things fast: what, when and where, and why this one.

Our channels: social posts and stories (posted by hand by the owner), flyers and posters, the event pages on the site, and personal offers shown in a past buyer's account on the site and in the app (in-app notifications later, once built). We send no e-mail (CLAUDE.md rule 6).

## Message anatomy
- Hook (first line of a caption, headline of an event page, top line of a flyer): the event's strongest true fact. Artist or venue, plus date or city. "Fri 16 Jan: DJ One all night at Example Club" beats "Don't miss out!". On social the first line is all most people see before "more".
- Second line: completes the hook, never repeats it.
- One idea per post and one action. The action says what happens: "Tickets from 12 EUR, link in bio" or the button on the event page. Every link and QR code carries `?campaign=<id>`.
- Practical line near the action: date, doors, city, minimum age, price from.
- The visual carries the same facts as the text; describe it (and give alt text) in the post file.
- Hashtags: a few that name the venue, city and genre; no trending tags that have nothing to do with the night.

## What moves people, and how to use it truthfully
- Specificity: names, times, the room, the sound system. Vague hype reads as spam.
- Real scarcity only: "Early bird ends Sunday" when the event file or promo code says so; "last 40 tickets" only when `pay.py payments` and capacity show it.
- Belonging: write to the segment. In a past buyer's account offer: "You were at the opening night". On social, where anyone may read it: explain the venue in one line.
- Social proof with numbers we have: "600 of you have tickets". Never invented reviews or quotes.
- Timing: club nights sell in the last 72 hours, so the reminder two days before matters most. Festivals sell on announcement, at each price step, and on line-up news; travelling buyers need six weeks or more.
- Posting time: late afternoon or evening on weekdays for weekend nights. We do not measure reach, so judge by ticket sales in the 24 hours after each post.

## Sequences
- Club night: announce post (10-14 days before), reminder post or story with one new detail (2-3 days before), day-of story, thank-you post with the next date (day after). The event page and flyers are ready before the announce post.
- Festival: announce, each price-step deadline (one post each, 3-4 days before it ends), line-up news, travel and practical info on the event page, last tickets only if true.
- Re-engagement (bought once, silent for 90 days): a personal offer in their account naming what they attended and one relevant upcoming event (see the `retention-offers` skill), only for people who opted in and confirmed legal age. No discount in the first message. If no purchase after two attempts, stop for that venue.
- Personal messages (account offers, later in-app notifications): never more than two a week to one person (CLAUDE.md rule 5).

## Testing
One variable at a time, usually the hook or the visual. Run the two versions on comparable days (same weekday, same distance from the event), compare ticket sales in the 24 hours after each with `pay.py payments`, and write the result in `campaigns/<id>/results.md`. With a few sales either way the difference is noise: say so rather than declare a winner.

## Never
- Fake urgency, countdowns that reset, "only today" offers that repeat.
- Line-ups, prices or capacities that are not in `knowledge/events/`.
- Anything aimed at or attractive to minors; glorifying drunkenness or drugs.
- A real venue, festival or artist name without `reseller_agreement: yes` on the venue file.
- Discounts above the cap, or a discount as the first answer to slow sales.
- E-mail copy of any kind: no newsletters, no subject lines, no "check your inbox".
