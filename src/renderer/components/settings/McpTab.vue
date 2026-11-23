<script setup>
// Settings > MCP (epic 36 §3.5 / §6, FR-201, TOOLS-009). How to connect an
// external agent to the Insight MCP server, the AI tool access section
// (switch, scopes, setup snippets, recent calls; ToolAccessSection, moved from
// General) and the table of tools the server offers (AvailableToolsTable).
import { ref } from 'vue';
import ToolAccessSection from './ToolAccessSection.vue';
import AvailableToolsTable from './AvailableToolsTable.vue';

/** The setup steps, in order. */
const STEPS = Object.freeze([
  { title: 'Analyse the repository', text: 'Open it in this app and let the analysis finish. The server answers from what the analysis stored; a repository that has not been analysed answers every call with an error.' },
  { title: 'Turn on tool access', text: 'Switch on "Allow AI tools to query this app\'s data" below and choose the scopes. Off by default.' },
  { title: 'Add the server to your agent', text: 'Under Connect an external agent, pick Claude Code, Codex or Cursor. Run the command in a terminal, or add the config to the file named under it.' },
  { title: 'Restart the agent', text: 'Start a new agent session so it starts the server.' },
  { title: 'Check it works', text: 'Ask the agent to "list the Insight tools", then a question such as "which files are chokepoints?". Each call appears under Recent tool calls.' },
]);

/** What to know about the server. */
const FACTS = Object.freeze([
  { icon: 'source-repository', text: 'One server serves one repository. Add one entry per repository you want to query; the setup below is for the open repository.' },
  { icon: 'power-plug-off-outline', text: 'This app does not need to be running. The agent starts the server itself, and it reads the stored analysis. Re-analyse to refresh what it sees.' },
  { icon: 'lock-outline', text: "Tools can only read. They can't change your analysis or your repo." },
  { icon: 'cancel', text: 'While tool access is off, the server offers no tools and refuses every call.' },
  { icon: 'lan-disconnect', text: "The server runs on this machine and opens no network port. What the agent does with the results, including sending them to its own model, is up to the agent." },
]);

const access = ref({ enabled: false, scopes: { metrics: true, raw: true, source: true, ai: true } });
</script>

<template>
  <div data-settings-mcp style="display:flex;flex-direction:column;gap:28px">
    <div data-mcp-instructions style="display:flex;flex-direction:column;gap:12px">
      <div style="display:flex;flex-direction:column;gap:2px">
        <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Insight MCP server</span>
        <span style="font-size:.76rem;color:var(--om-text-muted)">Lets external agents such as Claude Code, Codex and Cursor query what this app has learned about a repository, through the Model Context Protocol.</span>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:14px 16px;display:flex;flex-direction:column;gap:14px">
        <span style="font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Set it up</span>
        <ol style="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:10px">
          <li v-for="(s, i) in STEPS" :key="s.title" data-mcp-step style="display:flex;gap:10px;align-items:flex-start">
            <span style="flex-shrink:0;width:20px;height:20px;border-radius:50%;background:var(--om-surface);border:1px solid var(--om-border);display:flex;align-items:center;justify-content:center;font-size:.66rem;font-weight:600;color:var(--om-mint)">{{ i + 1 }}</span>
            <span style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.8rem;font-weight:600;color:var(--om-text)">{{ s.title }}</span><span style="font-size:.74rem;color:var(--om-text-muted)">{{ s.text }}</span></span>
          </li>
        </ol>
        <ul style="margin:0;padding:12px 0 0;list-style:none;display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--om-border)">
          <li v-for="f in FACTS" :key="f.icon" data-mcp-fact style="display:flex;gap:8px;align-items:flex-start;font-size:.74rem;color:var(--om-text-muted)">
            <span :class="'mdi mdi-' + f.icon" style="font-size:.9rem;line-height:1.1"></span><span>{{ f.text }}</span>
          </li>
        </ul>
      </div>
    </div>

    <ToolAccessSection @change="access = $event" />

    <AvailableToolsTable :enabled="access.enabled" :scopes="access.scopes" />
  </div>
</template>
