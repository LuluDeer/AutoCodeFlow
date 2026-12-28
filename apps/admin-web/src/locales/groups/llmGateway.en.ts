// i18n group (en) — unit `llmGateway`: OpenAI-compatible gateway admin panel (aliases / key policies / call logs).

export default {
  'llmGateway.title': 'LLM Gateway',
  'llmGateway.description':
    'OpenAI-compatible gateway: stable model aliases, per-key model allowlists and per-minute rate limits, call logs.',

  'llmGateway.tab.aliases': 'Model aliases',
  'llmGateway.tab.policies': 'Key policies',
  'llmGateway.tab.capabilities': 'Model capabilities',
  'llmGateway.tab.logs': 'Call logs',

  // ── Model aliases ─────────────────────────────────────────────────────
  'llmGateway.aliases.hint':
    'An alias points to a registered provider and model; aliases may chain to another alias. Targets are validated and cycles are rejected on save.',
  'llmGateway.aliases.save': 'Save alias mapping',
  'llmGateway.aliases.saved': 'Alias mapping saved',
  'llmGateway.aliases.providerPlaceholder': 'Registered provider id',
  'llmGateway.aliases.modelPlaceholder': 'Model name',
  'llmGateway.alias.fast': 'Fast',
  'llmGateway.alias.balanced': 'Balanced',
  'llmGateway.alias.reasoning': 'Reasoning',

  // ── Key policies ───────────────────────────────────────────────────────
  'llmGateway.policies.hint':
    'Per-API-key model allowlist and per-minute call limit. Keys without a policy are allowed by default.',
  'llmGateway.policies.col.key': 'Key',
  'llmGateway.policies.col.allowedModels': 'Model allowlist',
  'llmGateway.policies.col.rateLimit': 'Calls / minute',
  'llmGateway.policies.col.concurrency': 'Concurrency limit',
  'llmGateway.policies.col.enabled': 'Enabled',
  'llmGateway.policies.expiresAt': 'Expires',
  'llmGateway.policies.col.actions': 'Actions',
  'llmGateway.policies.edit': 'Edit',
  'llmGateway.policies.delete': 'Delete',
  'llmGateway.policies.deleteConfirm':
    'Delete the gateway policy for this key? It falls back to default allow after deletion.',
  'llmGateway.policies.save': 'Save policy',
  'llmGateway.policies.saved': 'Policy saved',
  'llmGateway.policies.empty': 'No key policy yet',
  'llmGateway.policies.modelsPlaceholder': 'Type a model name and press Enter; empty means unrestricted',
  'llmGateway.policies.rateLimitPlaceholder': 'Empty means unlimited',
  'llmGateway.policies.concurrencyPlaceholder': 'Empty means unlimited concurrency',

  // ── Model capabilities ──────────────────────────────────────────────────
  'llmGateway.capabilities.hint':
    'Register context window and vision support per providerId/model. Unregistered targets are allowed by default.',
  'llmGateway.capabilities.col.provider': 'Provider / model',
  'llmGateway.capabilities.col.contextWindow': 'Context window',
  'llmGateway.capabilities.col.vision': 'Vision support',
  'llmGateway.capabilities.col.actions': 'Actions',
  'llmGateway.capabilities.providerPlaceholder': 'Provider id',
  'llmGateway.capabilities.modelPlaceholder': 'Model name',
  'llmGateway.capabilities.windowPlaceholder': 'Empty means unknown',
  'llmGateway.capabilities.add': 'Add entry',
  'llmGateway.capabilities.remove': 'Remove',
  'llmGateway.capabilities.save': 'Save capability table',
  'llmGateway.capabilities.saved': 'Capability table saved',
  'llmGateway.capabilities.empty': 'No model capability entries yet',
  'llmGateway.capabilities.chipsLabel': 'Protocol support',
  'llmGateway.capabilities.chip.tools': 'Tool calling',
  'llmGateway.capabilities.chip.embeddings': 'Embeddings',
  'llmGateway.capabilities.chip.vision': 'Vision',
  'llmGateway.capabilities.chip.streaming': 'Streaming',

  // ── Quick Connect (OpenAI SDK / curl / CLI) ────────────────────────────
  'llmGateway.quickConnect.button': 'Quick Connect',
  'llmGateway.quickConnect.title': 'Quick Connect',
  'llmGateway.quickConnect.description':
    'Point an OpenAI SDK, curl, or a coding CLI / IDE at this gateway: the Base URL is the current origin + /api/v1, and models use the stable aliases.',
  'llmGateway.quickConnect.baseUrl': 'Base URL',
  'llmGateway.quickConnect.modelAlias': 'Model alias',
  'llmGateway.quickConnect.modelAliasHint':
    'Pick the stable alias used in the snippets; aliases marked "Not configured" only work after saving a mapping above.',
  'llmGateway.quickConnect.aliasUnconfigured': 'Not configured',
  'llmGateway.quickConnect.apiKeyHint':
    'Replace acf_your_gateway_key with a gateway key created on the API Keys page.',
  'llmGateway.quickConnect.snippet.node': 'OpenAI Node SDK',
  'llmGateway.quickConnect.snippet.python': 'OpenAI Python SDK',
  'llmGateway.quickConnect.snippet.curl': 'curl',
  'llmGateway.quickConnect.snippet.cli': 'Coding CLI / IDE env vars',
  'llmGateway.quickConnect.cliHint':
    'With these environment variables set, OpenAI-compatible coding CLIs and IDE extensions route straight through the LLM gateway.',
  'llmGateway.quickConnect.embeddingNote':
    'Embeddings: POST /api/v1/embeddings with a real embedding model name (e.g. text-embedding-3-small).',
  'llmGateway.quickConnect.copy': 'Copy',
  'llmGateway.quickConnect.copied': 'Copied',
  'llmGateway.quickConnect.copyFailed': 'Copy failed, please select the text and copy manually',

  // ── Call logs ─────────────────────────────────────────────────────────
  'llmGateway.logs.col.time': 'Time',
  'llmGateway.logs.col.requested': 'Requested model',
  'llmGateway.logs.col.resolved': 'Resolved model',
  'llmGateway.logs.col.status': 'Status',
  'llmGateway.logs.col.tokens': 'Tokens',
  'llmGateway.logs.col.latency': 'Latency',
  'llmGateway.logs.col.error': 'Error code',
  'llmGateway.logs.status.ok': 'Success',
  'llmGateway.logs.status.error': 'Upstream failed',
  'llmGateway.logs.status.denied': 'Denied by allowlist',
  'llmGateway.logs.status.rate_limited': 'Rate limited',
  'llmGateway.logs.filter.status': 'Status filter',
  'llmGateway.logs.refresh': 'Refresh',
  'llmGateway.logs.empty': 'No call records yet',
  'llmGateway.common.loadFailed': 'Failed to load',
};
