---
description: Send every campaign email that is due today and sync payments
---
email-marketer: for each folder in `campaigns/`, read `brief.md`, find steps dated today or earlier that are not in `results.md`, and send them (test first). Skip events that are sold out or past. Then sales-ops runs `python3 tools/sync_payments.py`. Report what was sent and synced. This command is meant to be run daily; the owner can schedule it with /schedule.
