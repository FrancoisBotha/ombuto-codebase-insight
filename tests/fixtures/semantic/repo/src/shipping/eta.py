"""Delivery estimates."""
import math
from datetime import date, timedelta


def add_business_days(start, days, holidays):
    current = start
    while days > 0:
        current += timedelta(days=1)
        if current.weekday() < 5 and current not in holidays:
            days -= 1
    return current


def great_circle_km(lat1, lon1, lat2, lon2):
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def choose_carrier(quotes, max_days):
    eligible = [q for q in quotes if q["days"] <= max_days]
    if not eligible:
        return None
    return min(eligible, key=lambda q: (q["price_cents"], q["days"]))
