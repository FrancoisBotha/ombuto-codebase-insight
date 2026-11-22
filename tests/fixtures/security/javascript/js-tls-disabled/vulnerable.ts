// Fixture for js-tls-disabled. Never executed.
import https from 'https';

export const agent = new https.Agent({ rejectUnauthorized: false }); // expect-match
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // expect-match
export const opts = { url: 'https://x', strictSSL: false }; // expect-match
