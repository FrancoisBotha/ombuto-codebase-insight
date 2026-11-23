// Destination constants from the sources listed in insight-expected.json.
// Transport wrappers are reduced to fetch; no fixture code is executed.
const OSV_API = 'https://api.osv.dev';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const PYPI_API = 'https://pypi.org/pypi';
const CRATES_API = 'https://crates.io/api/v1/crates';
const GO_PROXY = 'https://proxy.golang.org';
const NUGET_REGISTRATION = 'https://api.nuget.org/v3/registration5-gz-semver2';
const MAVEN_CENTRAL = 'https://repo1.maven.org/maven2';
const RUBYGEMS_API = 'https://rubygems.org/api';
const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const MODEL_HOST = 'https://huggingface.co';
const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
async function requests() {
  await fetch(OSV_API);
  await fetch(NPM_REGISTRY);
  await fetch(PYPI_API);
  await fetch(CRATES_API);
  await fetch(GO_PROXY);
  await fetch(NUGET_REGISTRATION);
  await fetch(MAVEN_CENTRAL);
  await fetch(RUBYGEMS_API);
  await fetch(OPENAI_CHAT_URL);
  await fetch(ANTHROPIC_MESSAGES_URL);
  await fetch(OPENROUTER_CHAT_URL);
  await fetch(MODEL_HOST);
  await fetch(DEFAULT_OLLAMA_ENDPOINT);
}
