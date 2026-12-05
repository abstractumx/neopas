---
description: Sync payments and list the social posts and other campaign steps due today
---
1. sales-ops runs `python3 tools/sync_payments.py` so HubSpot has every sale.
2. marketing-director: for each folder in `campaigns/`, read `brief.md` and find the steps dated today or earlier that are not yet in `results.md`. Skip events that are sold out or past. For each due step:
   - social post or story: give the file in `campaigns/<id>/social/` for the owner to post by hand, with the link it carries (`?campaign=<id>`);
   - flyers or posters to print or hand out: give the files in `campaigns/<id>/flyers/`;
   - a change to the event page (for example an early-bird deadline): ask sales-ops to run `python3 tools/pay.py publish` once the owner has updated the event file;
   - a promo code that starts or ends: ask sales-ops (`tools/pay.py`, within the cap);
   - a personal offer: only as the loyalty-manager's proposal in `campaigns/<id>/offers.md` until the site can show offers in the account.
   Write one line per step in `results.md` (date, step, "handed to the owner" or what was done) so it is not listed again.
3. Report: payments synced, and the list of what the owner has to post, print or confirm today.

Nothing is sent by e-mail (CLAUDE.md rule 6). This command is meant to be run daily; the owner can schedule it with /schedule.
