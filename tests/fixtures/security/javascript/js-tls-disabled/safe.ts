// Safe counterpart for js-tls-disabled.
import https from 'https';

export function agentFor(ca: string) {
  return new https.Agent({ rejectUnauthorized: true, ca });
}
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';
