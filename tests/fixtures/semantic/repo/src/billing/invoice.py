"""Invoice documents."""
from decimal import Decimal, ROUND_HALF_UP

VAT_RATES = {"GB": Decimal("0.20"), "DE": Decimal("0.19"), "FR": Decimal("0.20"), "AU": Decimal("0.10")}


def apply_vat(net_cents, country_code, business_customer):
    if business_customer and country_code != "GB":
        return net_cents, 0
    rate = VAT_RATES.get(country_code, Decimal("0"))
    tax = (Decimal(net_cents) * rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return net_cents + int(tax), int(tax)


def next_invoice_number(last_number, year):
    prefix, _, seq = last_number.rpartition("-")
    if not prefix.endswith(str(year)):
        return f"INV-{year}-00001"
    return f"INV-{year}-{int(seq) + 1:05d}"


def build_invoice_lines(order):
    lines = []
    for item in order["items"]:
        amount = item["unit_cents"] * item["quantity"]
        lines.append({"description": item["title"], "quantity": item["quantity"], "amount": amount})
    if order.get("discount_cents"):
        lines.append({"description": "Discount", "quantity": 1, "amount": -order["discount_cents"]})
    return lines
