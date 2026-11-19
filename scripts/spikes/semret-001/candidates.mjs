// SEMRET-001 embedding candidates. URLs, sizes and SHA-256 (the LFS oid) come
// from the Hugging Face API, checked 2026-11-19; the downloaded files were
// hashed locally and matched. Licences were read from the model-card metadata
// of both the GGUF repo and the base model it was converted from; a model is
// `redistributable` when both allow redistribution of the weights (the app
// downloads the file on demand from the URL below and never bundles it).
//
// queryPrefix / docPrefix are the task prefixes each model card asks for.

export const CANDIDATES = Object.freeze([
  {
    id: 'jina-embeddings-v2-base-code-q8_0',
    name: 'Jina Embeddings v2 Base Code (Q8_0)',
    params: '161M',
    filename: 'jina-embeddings-v2-base-code-q8_0.gguf',
    url: 'https://huggingface.co/ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF/resolve/main/jina-embeddings-v2-base-code-q8_0.gguf',
    sizeBytes: 172869280,
    sha256: '3bd1722f09350209aa3ada93df55882666c58194bfbbbe81c30545d731cb4e7a',
    dims: 768,
    trainContext: 8192,
    licence: 'Apache-2.0',
    licenceUrl: 'https://huggingface.co/jinaai/jina-embeddings-v2-base-code',
    redistributable: true,
    publisher: 'ggml-org (llama.cpp maintainers), converted from jinaai/jina-embeddings-v2-base-code',
    queryPrefix: '',
    docPrefix: '',
  },
  {
    id: 'coderankembed-q8_0',
    name: 'CodeRankEmbed (Q8_0)',
    params: '137M',
    filename: 'coderankembed-q8_0.gguf',
    url: 'https://huggingface.co/brandtcormorant/CodeRankEmbed-Q8_0-GGUF/resolve/main/coderankembed-q8_0.gguf',
    sizeBytes: 146029792,
    sha256: '666db8df27c88570cdc07adca28646260038b8ca65354911d57b936ebf56efaa',
    dims: 768,
    trainContext: 2048,
    licence: 'MIT',
    licenceUrl: 'https://huggingface.co/nomic-ai/CodeRankEmbed',
    redistributable: true,
    publisher: 'community upload (brandtcormorant, GGUF-my-repo) of nomic-ai/CodeRankEmbed; no first-party GGUF exists',
    queryPrefix: 'Represent this query for searching relevant code: ',
    docPrefix: '',
  },
  {
    id: 'qwen3-embedding-0.6b-q8_0',
    name: 'Qwen3-Embedding 0.6B (Q8_0)',
    params: '596M',
    filename: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf',
    sizeBytes: 639150592,
    sha256: '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439',
    dims: 1024,
    trainContext: 32768,
    licence: 'Apache-2.0',
    licenceUrl: 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF',
    redistributable: true,
    publisher: 'Qwen (first party)',
    queryPrefix: 'Instruct: Given a question about a codebase, retrieve the source code that answers it\nQuery: ',
    docPrefix: '',
  },
  {
    id: 'nomic-embed-text-v1.5-q8_0',
    name: 'Nomic Embed Text v1.5 (Q8_0), general-text baseline',
    params: '137M',
    filename: 'nomic-embed-text-v1.5.Q8_0.gguf',
    url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q8_0.gguf',
    sizeBytes: 146146432,
    sha256: '3e24342164b3d94991ba9692fdc0dd08e3fd7362e0aacc396a9a5c54a544c3b7',
    dims: 768,
    trainContext: 2048,
    licence: 'Apache-2.0',
    licenceUrl: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5',
    redistributable: true,
    publisher: 'Nomic AI (first party)',
    queryPrefix: 'search_query: ',
    docPrefix: 'search_document: ',
  },
]);

/**
 * Candidates considered and rejected without a run, with the reason.
 */
export const NOT_RUN = Object.freeze([
  {
    id: 'nomic-embed-code',
    reason: '7B parameters (Q4_K_M is 4.4 GB): too large to call small, and far too slow for NFR-029 on CPU.',
    licence: 'Apache-2.0',
  },
  {
    id: 'embeddinggemma-300m',
    reason: 'Gemma Terms of Use add use restrictions that pass to redistributed copies; not a plain open licence.',
    licence: 'Gemma Terms of Use',
  },
]);
