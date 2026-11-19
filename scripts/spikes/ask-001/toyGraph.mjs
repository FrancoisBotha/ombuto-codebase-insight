// ASK-001 spike: a 3-node LangGraph.js graph shaped like the Ask graph
// (retrieve → buildPrompt → generate). It streams `updates` (one event per
// node, which become the Ask screen's thinking steps) and `custom` events
// (tokens written by the generate node). The generator is injectable so the
// bench can plug the real inference host in.
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';

export const TOY_NODES = ['retrieve', 'buildPrompt', 'generate'];

const State = Annotation.Root({
  question: Annotation(),
  snippets: Annotation(),
  prompt: Annotation(),
  answer: Annotation(),
});

async function* fakeTokens() {
  for (const t of ['The ', 'worker ', 'starts ', 'in ', 'main.js ', '[1:1-5].']) yield t;
}

export function buildToyGraph({ generateTokens = fakeTokens } = {}) {
  return new StateGraph(State)
    .addNode('retrieve', async (s) => ({ snippets: [`snippet for: ${s.question}`] }))
    .addNode('buildPrompt', async (s) => ({ prompt: `${s.snippets.join('\n')}\nQuestion: ${s.question}` }))
    .addNode('generate', async (s, config) => {
      let answer = '';
      for await (const t of generateTokens(s.prompt)) {
        answer += t;
        config.writer?.({ token: t });
      }
      return { answer };
    })
    .addEdge(START, 'retrieve')
    .addEdge('retrieve', 'buildPrompt')
    .addEdge('buildPrompt', 'generate')
    .addEdge('generate', END)
    .compile();
}

export async function runToyGraph(question, opts = {}) {
  const graph = buildToyGraph(opts);
  const nodeEvents = [];
  const tokens = [];
  const final = { question };
  const stream = await graph.stream({ question }, { streamMode: ['updates', 'custom'] });
  for await (const [mode, chunk] of stream) {
    if (mode === 'updates') {
      for (const [node, update] of Object.entries(chunk)) {
        nodeEvents.push(node);
        Object.assign(final, update);
      }
    } else if (mode === 'custom') {
      tokens.push(chunk.token);
    }
  }
  return { nodeEvents, tokens, final };
}
