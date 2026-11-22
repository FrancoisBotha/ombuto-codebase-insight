// Settings > AI tool access > "Connect an external agent" (TOOLS-005, epic 36
// §3.5, FR-201): the command and config snippet that add the insight-mcp
// server for the open repo to Claude Code, Codex and Cursor. Main resolves
// every path (the Electron binary, src/mcp/server.js, the repo and userData)
// so the snippets work as copied. The server runs as
//
//   ELECTRON_RUN_AS_NODE=1 <electron> <app>/src/mcp/server.js --repo <repo> --user-data <userData>
//
// One server serves one repo, so each repo gets its own server name
// (insight-<repo slug>). Pure: no I/O, no Electron.

/** The agents, in picker order. */
export const AGENT_IDS = Object.freeze(['claude-code', 'codex', 'cursor']);

const ENV = Object.freeze({ ELECTRON_RUN_AS_NODE: '1' });

/** The MCP server name for a repo: insight-<lowercase slug of its name>. */
export function mcpServerName(repoName) {
  const slug = String(repoName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? `insight-${slug}` : 'insight';
}

/** A shell word: double quotes on Windows (PowerShell and cmd), single quotes elsewhere. */
function shellQuote(value, platform) {
  const s = String(value);
  if (platform === 'win32') return `"${s.replace(/"/g, '\\"')}"`;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/** A TOML basic string (JSON's escapes are valid TOML escapes). */
const tomlString = (value) => JSON.stringify(String(value));

/**
 * @param {object} p
 * @param {string} p.platform       process.platform
 * @param {string} p.electronPath   the Electron binary (process.execPath in main)
 * @param {string} p.serverPath     absolute path of src/mcp/server.js
 * @param {string} p.userDataPath   app.getPath('userData')
 * @param {string} p.repoPath       the open repo
 * @param {string} [p.repoName]     its display name (defaults to the folder name)
 * @returns {{repoPath: string, repoName: string, serverName: string,
 *            agents: Array<{id: string, label: string, command: string, commandLabel: string,
 *                           config: string, configFile: string, configLabel: string}>}}
 */
export function buildAgentSnippets({ platform, electronPath, serverPath, userDataPath, repoPath, repoName }) {
  const name = repoName || String(repoPath).split(/[\\/]/).filter(Boolean).pop() || '';
  const serverName = mcpServerName(name);
  const args = [serverPath, '--repo', repoPath, '--user-data', userDataPath];
  const q = (v) => shellQuote(v, platform);
  const argLine = [q(electronPath), q(serverPath), '--repo', q(repoPath), '--user-data', q(userDataPath)].join(' ');
  const envFlags = Object.entries(ENV).map(([k, v]) => `--env ${k}=${v}`).join(' ');
  const envPrefix =
    platform === 'win32'
      ? `${Object.entries(ENV).map(([k, v]) => `$env:${k}=${v}`).join('; ')}; & `
      : `${Object.entries(ENV).map(([k, v]) => `${k}=${v}`).join(' ')} `;

  const jsonConfig = JSON.stringify({ mcpServers: { [serverName]: { command: electronPath, args, env: { ...ENV } } } }, null, 2);
  const tomlConfig = [
    `[mcp_servers.${serverName}]`,
    `command = ${tomlString(electronPath)}`,
    `args = [${args.map(tomlString).join(', ')}]`,
    `env = { ${Object.entries(ENV).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ')} }`,
  ].join('\n');

  return {
    repoPath,
    repoName: name,
    serverName,
    agents: [
      {
        id: 'claude-code',
        label: 'Claude Code',
        command: `claude mcp add ${serverName} ${envFlags} -- ${argLine}`,
        commandLabel: 'Run in a terminal',
        config: jsonConfig,
        configFile: '.mcp.json',
        configLabel: 'Or add to .mcp.json in your project',
      },
      {
        id: 'codex',
        label: 'Codex',
        command: `codex mcp add ${serverName} ${envFlags} -- ${argLine}`,
        commandLabel: 'Run in a terminal',
        config: tomlConfig,
        configFile: '~/.codex/config.toml',
        configLabel: 'Or add to ~/.codex/config.toml',
      },
      {
        id: 'cursor',
        label: 'Cursor',
        command: `${envPrefix}${argLine}`,
        commandLabel: 'The server command (to check it starts)',
        config: jsonConfig,
        configFile: '.cursor/mcp.json',
        configLabel: 'Add to .cursor/mcp.json in your project (or ~/.cursor/mcp.json)',
      },
    ],
  };
}
