---
description: Bring the development board up to date and publish it to the owner's Development page. Optional argument - what changed or what to add
---
What changed: $ARGUMENTS

project-manager: follow the development-flow skill. Read `git log` since the board's `status.updated`, the handbook's "Where we are" and anything named above. Update `development/board.yml` (and `development/system.yml` if the parts of the system changed), run `python3 tools/devboard.py check`, then `python3 tools/devboard.py publish`. On this Mac's preview use `--site http://localhost:3100`; without it the board goes to the site in `SITE_URL`.

Report: what changed on the board, the three items next up, what waits on the owner, and the address of the page. If publish is refused, say what the tool answered and stop there.
