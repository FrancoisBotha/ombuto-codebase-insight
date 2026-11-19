// Outbound mail.
import crypto from 'node:crypto';

export function signUnsubscribeLink(baseUrl, userId, secret) {
  const mac = crypto.createHmac('sha256', secret).update(String(userId)).digest('hex').slice(0, 32);
  return `${baseUrl}/u/${encodeURIComponent(userId)}?t=${mac}`;
}

export function dedupeRecipients(addresses) {
  const seen = new Set();
  const out = [];
  for (const raw of addresses) {
    const a = raw.trim().toLowerCase();
    if (!a || seen.has(a)) continue;
    seen.add(a);
    out.push(a);
  }
  return out;
}

export function buildDailyDigest(events, user) {
  const mine = events.filter((e) => e.userId === user.id);
  if (mine.length === 0) return null;
  const byType = Object.groupBy(mine, (e) => e.type);
  const sections = Object.entries(byType).map(([type, list]) => `${type}: ${list.length}`);
  return { to: user.email, subject: `Your day: ${mine.length} updates`, body: sections.join('\n') };
}
