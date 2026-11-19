"""Back-office exports."""
import csv
import io
from collections import defaultdict


def orders_to_csv(orders):
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    writer.writerow(["id", "customer", "total"])
    for o in orders:
        writer.writerow([o["id"], o["customer"], f"{o['total_cents'] / 100:.2f}"])
    return buf.getvalue()


def revenue_by_month(orders):
    totals = defaultdict(int)
    for o in orders:
        totals[o["placed_at"].strftime("%Y-%m")] += o["total_cents"]
    return dict(sorted(totals.items()))
