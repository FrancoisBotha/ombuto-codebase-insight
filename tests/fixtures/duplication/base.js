// Duplication fixture (CQUAL-002): the original copy of summariseOrders
// (lines 4-22), followed by code that appears in no other fixture.

export function summariseOrders(orders, taxRate) {
  const totals = { gross: 0, net: 0, items: 0 };
  for (const order of orders) {
    if (!order || order.cancelled) {
      continue;
    }
    for (const line of order.lines) {
      const amount = line.price * line.quantity;
      totals.gross += amount;
      totals.net += amount * (1 - taxRate);
      totals.items += line.quantity;
    }
    if (order.discount > 0) {
      totals.net -= order.discount;
    }
  }
  totals.average = totals.items > 0 ? totals.net / totals.items : 0;
  return totals;
}

export class OrderBook {
  constructor(limit) {
    this.limit = limit;
    this.entries = new Map();
  }

  add(id, order) {
    if (this.entries.size >= this.limit) {
      throw new Error(`order book is full (${this.limit})`);
    }
    this.entries.set(id, order);
    return this.entries.size;
  }
}
