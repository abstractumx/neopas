---
description: Write the weekly performance report
---
sales-ops runs `python3 tools/sync_payments.py`, then analyst writes `reports/weekly-<today>.md` and a heat map with `python3 tools/geo_heatmap.py --days 7`. Summarise the three most important numbers and the recommendations in chat.
