---
description: Write the weekly performance report
---
sales-ops runs `python3 tools/sync_payments.py`, then analyst writes `reports/weekly-<today>.md` and a heat map with `python3 tools/geo_heatmap.py --days 7`. The report uses sales (tickets and revenue, attributed by `?campaign=<id>`), not sends: we send no e-mail, and the reach of social posts and flyers is not measured by our tools. Summarise the three most important numbers and the recommendations in chat.
