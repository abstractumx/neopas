---
description: Put an event on sale and start its campaign. Argument: event slug
---
Event: $ARGUMENTS

1. sales-ops: `python3 tools/pay.py club-status <club>`; if the club is not ready, stop and print the onboarding step. Then `python3 tools/pay.py publish`.
2. marketing-director: write `campaigns/<event-slug>/brief.md`.
3. copywriter: write every social post in the brief and the event page text (`campaigns/<event-slug>/event-page.md`, a proposal for the body of the event file). flyer-designer: the flyers and posters the brief asks for (`campaigns/<event-slug>/flyers/`, rendered with `python3 tools/flyer.py`).
4. compliance-guard: check them, flyers included. Fix and recheck until all pass.
5. If the event page text passed, catalogue-curator puts it into the body of `knowledge/events/<event-slug>.md` (never the front-matter facts) and sales-ops runs `python3 tools/pay.py publish` again.
6. Report: what is live (the event page link with `?campaign=<event-slug>`), the social posts due today for the owner to post by hand, the flyer files ready to print, and what is scheduled for which dates (later steps come up with /run-due). Nothing is sent by e-mail (CLAUDE.md rule 6).
