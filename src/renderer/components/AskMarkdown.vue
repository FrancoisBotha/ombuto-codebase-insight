<script setup>
// Renders an AI answer as sanitised Markdown (epic 10 NFR-016). The text is
// parsed by lib/askMarkdown.js into plain data and rendered with text
// interpolation only: raw HTML in the answer stays literal text, links are
// inert (no anchor, the target is shown as text) and code is display-only.
import { computed } from 'vue';
import { parseMarkdown } from '../lib/askMarkdown.js';

const props = defineProps({ text: { type: String, default: '' } });
const blocks = computed(() => parseMarkdown(props.text));
const HEADING_SIZE = { 1: '.98rem', 2: '.92rem', 3: '.88rem' };
const headingStyle = (level) =>
  `margin:0;font-size:${HEADING_SIZE[level] ?? '.84rem'};font-weight:600;color:var(--om-text-strong)`;
const linkTarget = (t) => (t.href && t.href !== t.text ? ` (${t.href})` : '');
</script>

<template>
  <div class="ask-md" style="display:flex;flex-direction:column;gap:8px;font-size:.84rem;line-height:1.6;color:var(--om-text);text-wrap:pretty;overflow-wrap:anywhere">
    <template v-for="(b, bi) in blocks" :key="bi">
      <component :is="'h' + Math.min(6, b.level + 2)" v-if="b.type === 'heading'" data-md="heading" :style="headingStyle(b.level)">
        <template v-for="(t, ti) in b.inline" :key="ti"><code v-if="t.type === 'code'" data-md="code" style="font-family:var(--font-mono);font-size:.78rem;padding:0 4px;border-radius:3px;background:var(--om-inset)">{{ t.text }}</code><strong v-else-if="t.type === 'strong'">{{ t.text }}</strong><em v-else-if="t.type === 'em'">{{ t.text }}</em><span v-else-if="t.type === 'link'" data-md="link" style="text-decoration:underline dotted;color:var(--om-text-value)">{{ t.text }}<span style="color:var(--om-text-muted);font-family:var(--font-mono);font-size:.74rem">{{ linkTarget(t) }}</span></span><template v-else>{{ t.text }}</template></template>
      </component>
      <p v-else-if="b.type === 'paragraph'" style="margin:0">
        <template v-for="(t, ti) in b.inline" :key="ti"><code v-if="t.type === 'code'" data-md="code" style="font-family:var(--font-mono);font-size:.78rem;padding:0 4px;border-radius:3px;background:var(--om-inset)">{{ t.text }}</code><strong v-else-if="t.type === 'strong'">{{ t.text }}</strong><em v-else-if="t.type === 'em'">{{ t.text }}</em><span v-else-if="t.type === 'link'" data-md="link" style="text-decoration:underline dotted;color:var(--om-text-value)">{{ t.text }}<span style="color:var(--om-text-muted);font-family:var(--font-mono);font-size:.74rem">{{ linkTarget(t) }}</span></span><template v-else>{{ t.text }}</template></template>
      </p>
      <blockquote v-else-if="b.type === 'quote'" style="margin:0;padding-left:10px;border-left:2px solid var(--om-border);color:var(--om-text-value)">
        <template v-for="(t, ti) in b.inline" :key="ti"><code v-if="t.type === 'code'" data-md="code" style="font-family:var(--font-mono);font-size:.78rem">{{ t.text }}</code><strong v-else-if="t.type === 'strong'">{{ t.text }}</strong><em v-else-if="t.type === 'em'">{{ t.text }}</em><span v-else-if="t.type === 'link'" data-md="link" style="text-decoration:underline dotted">{{ t.text }}{{ linkTarget(t) }}</span><template v-else>{{ t.text }}</template></template>
      </blockquote>
      <component :is="b.ordered ? 'ol' : 'ul'" v-else-if="b.type === 'list'" style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px">
        <li v-for="(item, ii) in b.items" :key="ii">
          <template v-for="(t, ti) in item" :key="ti"><code v-if="t.type === 'code'" data-md="code" style="font-family:var(--font-mono);font-size:.78rem;padding:0 4px;border-radius:3px;background:var(--om-inset)">{{ t.text }}</code><strong v-else-if="t.type === 'strong'">{{ t.text }}</strong><em v-else-if="t.type === 'em'">{{ t.text }}</em><span v-else-if="t.type === 'link'" data-md="link" style="text-decoration:underline dotted;color:var(--om-text-value)">{{ t.text }}<span style="color:var(--om-text-muted);font-family:var(--font-mono);font-size:.74rem">{{ linkTarget(t) }}</span></span><template v-else>{{ t.text }}</template></template>
        </li>
      </component>
      <pre v-else-if="b.type === 'code'" data-md="code-block" :data-lang="b.lang" style="margin:0;padding:8px 10px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border);font-family:var(--font-mono);font-size:.74rem;line-height:1.55;overflow:auto;white-space:pre">{{ b.text }}</pre>
    </template>
  </div>
</template>
