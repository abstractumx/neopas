---
description: Put an event on sale and start its campaign. Argument: event slug
---
Event: $ARGUMENTS

1. sales-ops: `python3 tools/pay.py club-status <club>`; if the club is not ready, stop and print the onboarding step. Then `python3 tools/pay.py publish`.
2. marketing-director: write `campaigns/<event-slug>/brief.md`.
3. copywriter: write every email and social post in the brief. flyer-designer: the flyers and posters the brief asks for (`campaigns/<event-slug>/flyers/`, rendered with `python3 tools/flyer.py`).
4. compliance-guard: check them, flyers included. Fix and recheck until all pass.
5. email-marketer: test-send, then send the emails due today. Later ones go out with /run-due.
6. Report: what is live, what was sent to how many, what is scheduled for which dates, the social posts waiting to be posted by hand, and the flyer files ready to print.
