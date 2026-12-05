---
# Copy to <event-slug>.md. The slug is the file name and must never change once tickets are on sale.
club: example-club
title: Example Night
date: 2027-01-16
end_date:               # only for multi-day festivals, YYYY-MM-DD
doors: "23:00"
min_age: 18
lineup: DJ One, DJ Two  # the first name is the headliner
soundcloud:             # link of ONE track by the headliner, e.g. https://soundcloud.com/<artist>/<track>; shown as "Listen to DJ One"
image:                  # optional picture of this night for its poster, a file in knowledge/events/images/; empty = the venue's photo
audience_age:           # the crowd's usual age range as the organiser states it, e.g. 25-35; empty if they did not say
audience_style:         # a few words from the organiser on who comes (max 120 characters); empty if they did not say
early_access:           # early birds (mainly festivals); delete these three lines if the event has none
  opens: 2027-01-02T10:00        # venue time: from now only people on the event's early-bird list (and pass holders) can buy
  public_sale: 2027-01-09T10:00  # venue time: from now everyone can buy
pass_seats:             # seats pass holders can reserve; empty = default share of capacity (0 if the venue takes no passes)
pass_ticket_type: standard   # the ticket type a pass entry is equal to (sets the venue's fee)
ticket_types:
  - id: early
    name: Early bird
    price: 12
    capacity: 100
    early_bird: yes            # sold during the early window to list members only; what is left opens to everyone at public_sale
    commission_percent: 14     # our share on this ticket type; leave out to use the venue's commission
  - id: standard
    name: Standard
    price: 18
    capacity: 400
  - id: vip
    name: VIP table (per person)
    price: 60
    capacity: 40
---
Free text about the night. Prices here are the only prices: the tools refuse anything else.
