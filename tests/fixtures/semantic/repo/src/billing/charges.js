// Card charges for subscriptions.
import { gateway } from '../gateway/client.js';
import { jobs } from '../jobs/queue.js';

const ATTEMPT_DELAYS_HOURS = [1, 6, 24, 72];

export function scheduleChargeAttempt(subscription, previousAttempts) {
  if (previousAttempts >= ATTEMPT_DELAYS_HOURS.length) {
    subscription.status = 'past_due';
    return null;
  }
  const delayMs = ATTEMPT_DELAYS_HOURS[previousAttempts] * 3600 * 1000;
  const runAt = Date.now() + delayMs;
  return jobs.enqueue('charge', { subscriptionId: subscription.id, attempt: previousAttempts + 1 }, { runAt });
}

export function computeProration(oldPlan, newPlan, periodStart, periodEnd, now) {
  const total = periodEnd - periodStart;
  const left = Math.max(0, periodEnd - now);
  const unused = (oldPlan.priceCents * left) / total;
  const owed = (newPlan.priceCents * left) / total;
  return Math.round(owed - unused);
}

export async function refundCharge(chargeId, amountCents, reason) {
  const charge = await gateway.getCharge(chargeId);
  if (amountCents > charge.amountCents - charge.refundedCents) {
    throw new Error('cannot give back more than was taken');
  }
  return gateway.createRefund({ chargeId, amountCents, metadata: { reason } });
}
