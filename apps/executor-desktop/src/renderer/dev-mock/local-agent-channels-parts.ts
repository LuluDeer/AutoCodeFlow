/**
 * DEV mock 的 provider 夹具：从 local-agent-channels 的通道装配里抽出。
 * 每次调用返回一份新的可变数组，保持原有 per-channel 隔离语义。
 */

/** 创建 getProviders / saveProvider / testProvider 共用的 mock provider 列表。 */
export function createMockProviders(): Array<Record<string, unknown>> {
  return [
    {
      id: 'anthropic-main',
      label: 'Anthropic',
      model: 'claude-sonnet-4-6',
      models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
      modelConfigs: {
        'claude-sonnet-4-6': {
          contextWindow: 200_000,
          maxTokens: 16_384,
          temperature: 0.7,
          reasoningEffort: 'medium',
          thinkingBudget: 8_192,
          supportsVision: true,
          supportsTools: true,
          supportsJsonSchema: true,
          supportsWebSearch: false,
        },
        'claude-opus-4-6': {
          contextWindow: 200_000,
          maxTokens: 32_768,
          temperature: 0.5,
          reasoningEffort: 'xhigh',
          thinkingBudget: 24_576,
          supportsVision: true,
          supportsTools: true,
          supportsJsonSchema: true,
          supportsWebSearch: true,
        },
        'claude-haiku-4-5': {
          contextWindow: 200_000,
          maxTokens: 8_192,
          temperature: 0.3,
          reasoningEffort: 'off',
          supportsVision: true,
          supportsTools: true,
          supportsJsonSchema: false,
          supportsWebSearch: false,
        },
      },
      apiFormat: 'anthropic-messages',
      baseUrlMasked: 'https://api.anthropic.com/v1',
      apiKeyMasked: true,
      apiKeyPlaintext: false,
      timeoutMs: 60_000,
      enabled: true,
    },
    {
      id: 'lm-studio-local',
      label: 'LM Studio (Local)',
      model: 'qwen3-32b',
      models: ['qwen3-32b', 'qwen2.5-coder:14b'],
      modelConfigs: {
        'qwen3-32b': {
          contextWindow: 65_536,
          maxTokens: 8_192,
          temperature: 0.4,
          reasoningEffort: 'high',
          thinkingBudget: 10_240,
          supportsVision: false,
          supportsTools: true,
          supportsJsonSchema: true,
          supportsWebSearch: false,
        },
        'qwen2.5-coder:14b': {
          contextWindow: 32_768,
          maxTokens: 4_096,
          temperature: 0.2,
          reasoningEffort: 'off',
          supportsVision: false,
          supportsTools: true,
          supportsJsonSchema: false,
          supportsWebSearch: false,
        },
      },
      apiFormat: 'openai-completions',
      baseUrlMasked: 'http://127.0.0.1:1234/v1',
      apiKeyMasked: false,
      apiKeyPlaintext: false,
      timeoutMs: 120_000,
      enabled: true,
    },
  ];
}
