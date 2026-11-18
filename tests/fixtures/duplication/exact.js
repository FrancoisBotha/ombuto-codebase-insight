// Duplication fixture (CQUAL-002): an exact, verbatim copy of summariseOrders
// from base.js (lines 4-22), followed by code that appears in no other fixture.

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

export function nextState(state, event) {
  let step = 0;
  while (step < 3) {
    switch (event.type) {
      case 'open':
        state = 'open';
        break;
      case 'close':
        state = 'closed';
        break;
      default:
        step += 1;
    }
    step += 1;
  }
  return state;
}
