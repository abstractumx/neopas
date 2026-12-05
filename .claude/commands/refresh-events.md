---
description: Weekly freshness run - re-verify every listed event, drop past ones, scout new ones, republish
---
Run weekly.

1. event-scout: for every lead in `knowledge/leads/` whose `verified_on` is more than 7 days old, open its `official_url` and confirm the name, dates and city. Update the file and set `verified_on` to today. If the event is cancelled, postponed without a date, or the official page is gone, set `discover: no` and say why in the note. Leads whose date has passed: set `status: rejected` and `discover: no`.
2. event-scout: scout new events following the event-scouting skill, covering every region in turn (Europe, North America, South America, Asia-Pacific, Middle East and Africa) and the gaps `python3 tools/scout.py demand` shows. Run `python3 tools/scout.py check`.
3. catalogue-curator: check the venues and events we sell (dates passed, missing details).
4. sales-ops: `python3 tools/pay.py publish` so the site and its map show the current list.
5. Write `reports/refresh-<today>.md`: verified, changed, removed, added (by country), and anything that needs the owner. Summarise it in chat.
