// Duplication fixture (CQUAL-002): summariseOrders from base.js with every
// identifier renamed and the literals changed (lines 4-22), a type-2 clone.

export function tallyInvoices(invoices, vatRate) {
  const sums = { before: 0.0, after: 0.0, units: 0 };
  for (const invoice of invoices) {
    if (!invoice || invoice.voided) {
      continue;
    }
    for (const row of invoice.rows) {
      const value = row.unitPrice * row.count;
      sums.before += value;
      sums.after += value * (100 - vatRate);
      sums.units += row.count;
    }
    if (invoice.rebate > 1) {
      sums.after -= invoice.rebate;
    }
  }
  sums.mean = sums.units > 1 ? sums.after / sums.units : 1;
  return sums;
}

export const pickLargest = (values, limit) =>
  values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => b - a)
    .slice(0, limit)
    .map((v, i) => ({ rank: i + 1, value: v }));
