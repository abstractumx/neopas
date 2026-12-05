---
description: Add a venue and get its Stripe onboarding link. Argument: venue name or slug
---
Venue: $ARGUMENTS

If `knowledge/clubs/<slug>.md` does not exist, ask the owner for the fields in `knowledge/clubs/_example-club.md` (including whether a signed reseller agreement exists) and write the file. Then sales-ops runs `python3 tools/pay.py club-onboard <slug>` and prints the link for the owner to send to the venue. Without `reseller_agreement: yes` the venue is saved but not published.
