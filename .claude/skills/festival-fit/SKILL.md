---
name: festival-fit
description: Decide which festivals, clubs or events are worth pursuing or promoting, using sales data and a scoring model. Use when asked which event would sell best, to rank leads, to choose what to feature, or to match an event to an audience segment.
---
# Festival fit

Two questions, two methods. Always say how much data the answer rests on.

## A. Which leads should we pursue? (events we do not sell yet)
1. `python3 tools/scout.py score`. Each lead gets 0-100 from five parts (weights in `config/scout.yml`):
   - audience location: our buyers already live in that city or country
   - genre match: our buyers already buy that music
   - timing: 45-150 days ahead is ideal; under 21 days is too late to sign and promote
   - economics: capacity x cheapest price x our assumed share x commission
   - access: there is a contact and no exclusive ticketing partner
2. Read the `confidence` line. Under 50 tickets sold, audience parts are neutral, so the ranking is driven by timing, economics and access. Say so; call it a shortlist.
3. Check the top results by hand before recommending: is the date still right on the official site, has it sold out, has a line-up been announced since the lead was written?
4. Recommend at most five, each with: score, the two parts that drive it, the one thing that could sink it, and the next action (who contacts whom).
5. A high score is a reason to ask for an agreement, never a reason to list the event.

## B. Which of our events should we push, and to whom? (events on sale)
1. Sell-through: `python3 tools/pay.py payments --days 30` against the capacities in `knowledge/events/`. Events between 30% and 85% sold with more than two weeks to go repay promotion best. Under 30% close to the date needs a different offer, not more of the same emails. Over 85% needs no budget: say "last tickets" only if true.
2. Audience match per event: `python3 tools/hs.py contact-search --where agency_favorite_club=<club>` and `agency_favorite_genre=<genre>` for size; `python3 tools/geo_heatmap.py --club <club>` for where past buyers live. People who went to the same venue or genre, living within travel distance, come first.
3. For a festival, travel matters: buyers from other countries decide earlier. Start their messages earlier than for locals and include dates and the city in the subject.
4. Do not mail the same person about more than two events a week (the mail tool enforces this). When two events compete for one segment, the one with the nearer date or lower sell-through wins.
5. Output a table: event, tickets left, days left, segment, segment size, message angle. Then hand it to marketing-director.

## Honesty rules
- Never present an assumption (share of capacity, commission) as a forecast. Label it.
- No attribution claims the data cannot support: a sale without a campaign id is unattributed.
- If the data is too thin to rank, say that and name what data would fix it.
