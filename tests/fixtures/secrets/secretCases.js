// Fake secret fixtures for the shared secret-rules module (SECRT-001).
//
// Every value here is FAKE. Values are assembled by string concatenation so
// this file does not itself look like a committed credential to other
// scanners (GitHub push protection, the app's own secret scan of this repo).
//
// Each case: { ruleId, positive: [{ text, secret }], negative: [text] }
//   - positive.text   text that must produce a finding for ruleId
//   - positive.secret the exact secret value the finding's span must cover
//   - negative        text that must NOT produce a finding for ruleId

const j = (...parts) => parts.join('');
// Repeat `seed` and cut it to exactly `n` characters.
const fit = (seed, n) => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);

// --- fake values -----------------------------------------------------------
export const AWS_ACCESS_KEY = j('AKIA', 'ABCDEFGHIJKLWXYZ'); // 20 chars
export const AWS_ACCESS_KEY_DOCS = j('AKIA', 'IOSFODNN7EXAMPLE');
export const AWS_SECRET_KEY = j('wJalrXUtnFEMI/K7MDENG/', 'bPxRfiCYEXAMPLEKEY'); // 40 chars
export const GCP_API_KEY = j('AIza', 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'); // 39 chars
export const GCP_SA_KEY_ID = j('a1b2c3d4e5f6', '0718293a4b5c6d7e8f90', '12345678'); // 40 hex
export const AZURE_ACCOUNT_KEY = fit('Q7fa9Kd2Lm4Np6Rs8Tv0Xz1Bc3D5f7H9j1K2m4P6', 86) + '==';
export const AZURE_SHARED_KEY = fit('Zx8Cv6Bn4M2qW3eR5tY7uI9oP1aS2dF4gH6jK8lZ0x', 43) + '=';
export const GITHUB_PAT = j('gh', 'p_', fit('R4nd0mF4k3T0k3nV4lu3F0rT3st1ng', 36));
export const GITHUB_OAUTH = j('gh', 'o_', fit('Zq8Wn3Lp5Rt7Yv9Xb2Nc4Md6Kf8Hg0Js1A3', 36));
export const GITHUB_FINE_GRAINED = j(
  'github', '_pat_',
  fit('11ABCDEFG0aBcDeFgHiJkL', 22), '_',
  fit('MnOpQrStUvWxYz0123456789aBcDeFgHiJkLmNoPqRsTuVwXyZ', 59),
);
export const SLACK_BOT_TOKEN = j('xox', 'b-', '123456789012-', '1234567890123-', 'AbCdEfGhIjKlMnOpQrStUvWx');
export const SLACK_USER_TOKEN = j('xox', 'p-', '123456789012-', '123456789012-', '123456789012-', 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4');
export const SLACK_WEBHOOK_PATH = j('T0FAKE000', '/B0FAKE000/', 'AbCdEfGhIjKlMnOpQrStUvWx');
export const SLACK_WEBHOOK = j('https://hooks.slack', '.com/services/', SLACK_WEBHOOK_PATH);
export const STRIPE_SECRET = j('sk', '_live_', '51FakeKeyAbCdEfGhIjKlMnOp');
export const STRIPE_RESTRICTED = j('rk', '_test_', '51FakeKeyQrStUvWxYz012345');
export const PEM_BODY = [
  'MIIEowIBAAKCAQEAfakefakefakeFAKEFAKEfake0123456789abcdefABCDEFghij',
  'klmnopQRSTUVwxyz0123456789+/fakefakefakeFAKEFAKEfake0123456789abcd',
  'efABCDEFghijklmnopQRSTUVwxyz0123456789+/fakefakefakeFAKEFAKEfake01',
].join('\n');
export const PEM_RSA = j('-----BEGIN RSA ', 'PRIVATE KEY-----\n', PEM_BODY, '\n-----END RSA ', 'PRIVATE KEY-----');
export const PEM_OPENSSH = j('-----BEGIN OPENSSH ', 'PRIVATE KEY-----\n', PEM_BODY, '\n-----END OPENSSH ', 'PRIVATE KEY-----');
export const JWT = j(
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', '.',
  'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkZha2UgVXNlciJ9', '.',
  'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
);
export const DB_PASSWORD = j('Sup3r', 'S3cretPw9');
export const MONGO_PASSWORD = j('hunter2', 'Pass77');
export const MSSQL_PASSWORD = j('Tr0ub4dor', '&3xQ');
export const GENERIC_API_KEY = j('Zx9Qw3Er7T', 'y1Ui5Op2As8Df4');
export const GENERIC_CLIENT_SECRET = j('q8W2e4R6t8', 'Y0u2I4o6P8a0S2');

// Known public client keys (QFP-006, FR-254). Same shapes as the real thing,
// obviously fake contents.
export const ALGOLIA_SEARCH_KEY = j('f4k3a1g0', 'l1a5ea4c', 'hk3y0b1c', '2d3e4f5a'); // 32 chars
export const ALGOLIA_ADMIN_KEY = j('f4k3ad41', 'n0a1g0l1', 'ak3y9b8c', '7d6e5f4a'); // 32 chars
export const STRIPE_PUBLISHABLE_LIVE = j('pk', '_live_', '51FakeKeyAbCdEfGhIjKlMnOp');
export const STRIPE_PUBLISHABLE_TEST = j('pk', '_test_', '51FakeKeyQrStUvWxYz012345');
export const FIREBASE_WEB_KEY = j('F4k3F1r3', 'baseW3bK3y', '0a1b2c3d4e5f'); // generic shape
export const FIREBASE_AIZA_KEY = j('AIza', 'SyF4k3F1r3baseW3bK3y0a1b2c3d4e5f6g7'); // 39 chars
export const SENTRY_DSN_KEY = j('0f4k3', 'e1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c'); // 32 chars
export const SENTRY_DSN = j('https://', SENTRY_DSN_KEY, '@o000000.ingest.sentry.io/0000000');

/** Docusaurus-style DocSearch config (the pdfme case). */
export const DOCSEARCH_CONFIG = [
  'module.exports = {',
  '  themeConfig: {',
  '    algolia: {',
  "      appId: 'FAKEAPPID0',",
  `      apiKey: '${ALGOLIA_SEARCH_KEY}',`,
  "      indexName: 'fake-index',",
  '    },',
  '  },',
  '};',
].join('\n');

/**
 * Generic-rule texts that are public client keys: no finding at all.
 * Each: { name, text }.
 */
export const PUBLIC_KEY_NEGATIVES = [
  { name: 'Algolia DocSearch block (Docusaurus)', text: DOCSEARCH_CONFIG },
  {
    name: 'Algolia apiKey with appId and indexName within three lines',
    text: [
      'const search = instantsearch({',
      "  appId: 'FAKEAPPID0',",
      `  apiKey: "${ALGOLIA_SEARCH_KEY}",`,
      "  indexName: 'fake-index',",
      '});',
    ].join('\n'),
  },
  {
    name: 'apiKey inside a docsearch() object',
    text: `docsearch({\n  container: '#search',\n  apiKey: '${ALGOLIA_SEARCH_KEY}',\n});`,
  },
  {
    name: 'apiKey inside an object named algolia',
    text: `const algolia = {\n  apiKey: '${ALGOLIA_SEARCH_KEY}',\n};`,
  },
  { name: 'Stripe publishable live key', text: `STRIPE_PUBLIC_API_KEY=${STRIPE_PUBLISHABLE_LIVE}` },
  { name: 'Stripe publishable test key', text: `const stripeApiKey = '${STRIPE_PUBLISHABLE_TEST}';` },
  {
    name: 'Firebase web config with authDomain',
    text: [
      'const firebaseConfig = {',
      `  apiKey: "${FIREBASE_WEB_KEY}",`,
      '  authDomain: "fake-app.firebaseapp.com",',
      '};',
    ].join('\n'),
  },
  {
    name: 'Firebase web config with projectId',
    text: [
      'initializeApp({',
      '  projectId: "fake-app",',
      '  storageBucket: "fake-app.appspot.com",',
      `  apiKey: "${FIREBASE_WEB_KEY}",`,
      '});',
    ].join('\n'),
  },
  { name: 'Sentry DSN', text: `Sentry.init({ dsn: "${SENTRY_DSN}" });` },
];

/**
 * Texts that keep their finding although they look like a public key context.
 * Each: { name, text, ruleId, secret }.
 */
export const PUBLIC_KEY_STILL_REPORTED = [
  {
    name: 'adminApiKey in an Algolia block',
    text: [
      'algolia: {',
      "  appId: 'FAKEAPPID0',",
      `  adminApiKey: '${ALGOLIA_ADMIN_KEY}',`,
      "  indexName: 'fake-index',",
      '},',
    ].join('\n'),
    ruleId: 'generic-high-entropy',
    secret: ALGOLIA_ADMIN_KEY,
  },
  {
    name: 'ALGOLIA_ADMIN_KEY next to appId and indexName',
    text: [
      'ALGOLIA_APP_ID=FAKEAPPID0',
      'ALGOLIA_INDEX_NAME=fake-index',
      `ALGOLIA_ADMIN_KEY=${ALGOLIA_ADMIN_KEY}`,
    ].join('\n'),
    ruleId: 'generic-high-entropy',
    secret: ALGOLIA_ADMIN_KEY,
  },
  {
    name: 'apiKey with no appId and indexName nearby',
    text: `const client = createClient({\n  apiKey: '${ALGOLIA_SEARCH_KEY}',\n});`,
    ruleId: 'generic-high-entropy',
    secret: ALGOLIA_SEARCH_KEY,
  },
  {
    name: 'apiKey with only appId nearby',
    text: `appId: 'FAKEAPPID0',\napiKey: '${ALGOLIA_SEARCH_KEY}',`,
    ruleId: 'generic-high-entropy',
    secret: ALGOLIA_SEARCH_KEY,
  },
  {
    name: 'apiKey with appId and indexName more than three lines away',
    text: [
      "appId: 'FAKEAPPID0',",
      "indexName: 'fake-index',",
      'a: 1,',
      'b: 2,',
      'c: 3,',
      `apiKey: '${ALGOLIA_SEARCH_KEY}',`,
    ].join('\n'),
    ruleId: 'generic-high-entropy',
    secret: ALGOLIA_SEARCH_KEY,
  },
  {
    name: 'apiKey in an object with no authDomain or projectId',
    text: `const config = {\n  apiKey: "${FIREBASE_WEB_KEY}",\n  region: "eu",\n};`,
    ruleId: 'generic-high-entropy',
    secret: FIREBASE_WEB_KEY,
  },
  {
    name: 'Stripe secret key under apiKey in an Algolia block',
    text: `algolia: {\n  appId: 'X',\n  apiKey: '${STRIPE_SECRET}',\n  indexName: 'i',\n}`,
    ruleId: 'stripe-key',
    secret: STRIPE_SECRET,
  },
  {
    name: 'Firebase AIza key (GCP provider rule)',
    text: `const firebaseConfig = {\n  apiKey: "${FIREBASE_AIZA_KEY}",\n  projectId: "fake-app",\n};`,
    ruleId: 'gcp-api-key',
    secret: FIREBASE_AIZA_KEY,
  },
  {
    name: 'GitHub token under apiKey in a docsearch block',
    text: `docsearch({\n  appId: 'X',\n  apiKey: '${GITHUB_PAT}',\n  indexName: 'i',\n});`,
    ruleId: 'github-token',
    secret: GITHUB_PAT,
  },
];

// --- cases per rule --------------------------------------------------------
export const SECRET_CASES = [
  {
    ruleId: 'aws-access-key-id',
    positive: [
      { text: `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}`, secret: AWS_ACCESS_KEY },
      { text: `const id = "${AWS_ACCESS_KEY_DOCS}";`, secret: AWS_ACCESS_KEY_DOCS },
    ],
    negative: [
      'AWS_ACCESS_KEY_ID=AKIA1234',
      `prefix${AWS_ACCESS_KEY}suffix`,
      AWS_ACCESS_KEY.toLowerCase(),
    ],
  },
  {
    ruleId: 'aws-secret-access-key',
    positive: [
      { text: `aws_secret_access_key = ${AWS_SECRET_KEY}`, secret: AWS_SECRET_KEY },
      { text: `AWS_SECRET_ACCESS_KEY: "${AWS_SECRET_KEY}"`, secret: AWS_SECRET_KEY },
    ],
    negative: [
      'aws_secret_access_key = ${AWS_SECRET_ACCESS_KEY}',
      'aws_secret_access_key = tooShortValue123',
      `the value is ${AWS_SECRET_KEY.slice(0, 30)}`,
    ],
  },
  {
    ruleId: 'gcp-service-account-key',
    positive: [
      {
        text: `{\n  "type": "service_account",\n  "project_id": "fake-project",\n  "private_key_id": "${GCP_SA_KEY_ID}",\n  "client_email": "fake@fake-project.iam.gserviceaccount.com"\n}`,
        secret: GCP_SA_KEY_ID,
      },
    ],
    negative: [
      '{ "type": "service_account", "private_key_id": "" }',
      '{ "private_key_id": "not-a-hex-id" }',
    ],
  },
  {
    ruleId: 'gcp-api-key',
    positive: [
      { text: `GOOGLE_MAPS_KEY=${GCP_API_KEY}`, secret: GCP_API_KEY },
      { text: `fetch("https://maps.example.com/?key=${GCP_API_KEY}")`, secret: GCP_API_KEY },
    ],
    negative: ['AIzaShort', 'const label = "AIza is a prefix";'],
  },
  {
    ruleId: 'azure-storage-connection-string',
    positive: [
      {
        text: `DefaultEndpointsProtocol=https;AccountName=fakeacct;AccountKey=${AZURE_ACCOUNT_KEY};EndpointSuffix=core.windows.net`,
        secret: AZURE_ACCOUNT_KEY,
      },
    ],
    negative: [
      'UseDevelopmentStorage=true',
      'DefaultEndpointsProtocol=https;AccountName=fakeacct;AccountKey=;EndpointSuffix=core.windows.net',
    ],
  },
  {
    ruleId: 'azure-shared-access-key',
    positive: [
      {
        text: `Endpoint=sb://fake.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=${AZURE_SHARED_KEY}`,
        secret: AZURE_SHARED_KEY,
      },
    ],
    negative: [
      'Endpoint=sb://fake.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=',
      'SharedAccessKey=<your-key-here>',
    ],
  },
  {
    ruleId: 'github-token',
    positive: [
      { text: `GITHUB_TOKEN=${GITHUB_PAT}`, secret: GITHUB_PAT },
      { text: `token: '${GITHUB_OAUTH}'`, secret: GITHUB_OAUTH },
      { text: `export GH_PAT="${GITHUB_FINE_GRAINED}"`, secret: GITHUB_FINE_GRAINED },
    ],
    negative: ['ghp_short', j('gh', 'x_', fit('R4nd0mF4k3T0k3nV4lu3F0rT3st1ng', 36))],
  },
  {
    ruleId: 'slack-token',
    positive: [
      { text: `SLACK_BOT_TOKEN=${SLACK_BOT_TOKEN}`, secret: SLACK_BOT_TOKEN },
      { text: `slack: "${SLACK_USER_TOKEN}"`, secret: SLACK_USER_TOKEN },
    ],
    negative: ['xoxb-', 'xoxz-123456789012-1234567890123-abc', 'see xoxb tokens in docs'],
  },
  {
    ruleId: 'slack-webhook',
    positive: [{ text: `webhook_url: ${SLACK_WEBHOOK}`, secret: SLACK_WEBHOOK_PATH }],
    negative: ['https://hooks.slack.com/services/', 'https://api.slack.com/messaging/webhooks'],
  },
  {
    ruleId: 'stripe-key',
    positive: [
      { text: `STRIPE_SECRET_KEY=${STRIPE_SECRET}`, secret: STRIPE_SECRET },
      { text: `stripe(${JSON.stringify(STRIPE_RESTRICTED)})`, secret: STRIPE_RESTRICTED },
    ],
    negative: [j('pk', '_live_', '51FakeKeyAbCdEfGhIjKlMnOp'), j('sk', '_live_', 'short')],
  },
  {
    ruleId: 'private-key',
    positive: [
      { text: `# key\n${PEM_RSA}\n`, secret: PEM_RSA },
      { text: PEM_OPENSSH, secret: PEM_OPENSSH },
    ],
    negative: [
      j('-----BEGIN PUBLIC KEY-----\n', PEM_BODY, '\n-----END PUBLIC KEY-----'),
      j('-----BEGIN CERTIFICATE-----\n', PEM_BODY, '\n-----END CERTIFICATE-----'),
      j('Docs: a key starts with -----BEGIN RSA ', 'PRIVATE KEY----- and ends later.'),
    ],
  },
  {
    ruleId: 'jwt',
    positive: [{ text: `Authorization: Bearer ${JWT}`, secret: JWT }],
    negative: [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxMjM0NTY3ODkwIn0.',
    ],
  },
  {
    ruleId: 'database-connection-string',
    positive: [
      { text: `DATABASE_URL=postgres://app_user:${DB_PASSWORD}@db.internal:5432/app`, secret: DB_PASSWORD },
      { text: `uri = "mongodb+srv://admin:${MONGO_PASSWORD}@cluster0.example.net/db"`, secret: MONGO_PASSWORD },
      {
        text: `"Default": "Server=tcp:db.example.com;Database=app;User Id=sa;Password=${MSSQL_PASSWORD};"`,
        secret: MSSQL_PASSWORD,
      },
    ],
    negative: [
      'DATABASE_URL=postgres://app_user@db.internal:5432/app',
      'DATABASE_URL=postgres://user:${DB_PASSWORD}@db.internal/app',
      'redis://localhost:6379/0',
      'Server=tcp:db.example.com;Database=app;Integrated Security=true;',
      'https://user:pass@example.com/',
    ],
  },
  {
    ruleId: 'generic-high-entropy',
    positive: [
      { text: `api_key = "${GENERIC_API_KEY}"`, secret: GENERIC_API_KEY },
      { text: `  client_secret: '${GENERIC_CLIENT_SECRET}'`, secret: GENERIC_CLIENT_SECRET },
      { text: `ALGOLIA_ADMIN_KEY=${ALGOLIA_ADMIN_KEY}`, secret: ALGOLIA_ADMIN_KEY },
    ],
    negative: [
      DOCSEARCH_CONFIG,
      `STRIPE_PUBLIC_API_KEY=${STRIPE_PUBLISHABLE_LIVE}`,
      'api_key = "changeme_changeme_changeme"',
      'token = process.env.API_TOKEN',
      'password = "${PASSWORD}"',
      'api_key = "550e8400-e29b-41d4-a716-446655440000"',
      'secret_sha = "3f786850e387550fdab836ed7e6dc881de23001b"',
      'token: "aaaaaaaaaaaaaaaaaaaaaaaa1"',
      'const tokenizer = new Tokenizer();',
    ],
  },
];
