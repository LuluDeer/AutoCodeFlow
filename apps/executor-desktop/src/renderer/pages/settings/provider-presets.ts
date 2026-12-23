import type { LocalModelConfig, ProviderApiFormat } from '../../local-agent/types';

/**
 * 常用模型供应商预设模板（一键预填地址、协议、默认模型列表及各模型独立参数）。
 */
export interface ProviderPreset {
  id: string;
  group: 'cloud' | 'local';
  label: string;
  zhDesc: string;
  enDesc: string;
  apiFormat: ProviderApiFormat;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  modelConfigs: Record<string, LocalModelConfig>;
  needsApiKey: boolean;
}

export const CONTEXT_WINDOW_PRESETS = [
  { label: '32K', value: 32_768 },
  { label: '64K', value: 65_536 },
  { label: '128K', value: 131_072 },
  { label: '200K', value: 200_000 },
  { label: '1M', value: 1_000_000 },
] as const;

export const REASONING_EFFORT_OPTIONS = [
  { value: 'off', labelKey: 'settings.models.reasoningOff' },
  { value: 'minimal', labelKey: 'settings.models.reasoningMinimal' },
  { value: 'low', labelKey: 'settings.models.reasoningLow' },
  { value: 'medium', labelKey: 'settings.models.reasoningMedium' },
  { value: 'high', labelKey: 'settings.models.reasoningHigh' },
  { value: 'xhigh', labelKey: 'settings.models.reasoningXHigh' },
  { value: 'max', labelKey: 'settings.models.reasoningMax' },
] as const;

export const BUILTIN_REASONING_VALUES: ReadonlySet<string> = new Set(
  REASONING_EFFORT_OPTIONS.map((item) => item.value),
);

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    group: 'cloud',
    label: 'OpenAI',
    zhDesc: 'GPT-4o / o3 / GPT-4.1 官方接口',
    enDesc: 'Official OpenAI API endpoints',
    apiFormat: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'o3', 'o4-mini'],
    modelConfigs: {
      'gpt-4.1': {
        contextWindow: 1_000_000,
        maxTokens: 32_768,
        reasoningEffort: 'off',
        supportsVision: true,
        supportsTools: true,
        supportsJsonSchema: true,
        supportsWebSearch: true,
      },
      o3: {
        contextWindow: 200_000,
        maxTokens: 100_000,
        reasoningEffort: 'high',
        supportsVision: true,
        supportsTools: true,
        supportsJsonSchema: true,
        supportsWebSearch: true,
      },
      'o4-mini': {
        contextWindow: 200_000,
        maxTokens: 65_536,
        reasoningEffort: 'medium',
        supportsVision: true,
        supportsTools: true,
        supportsJsonSchema: true,
        supportsWebSearch: false,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'anthropic',
    group: 'cloud',
    label: 'Anthropic',
    zhDesc: 'Claude Sonnet / Opus / Haiku 官方接口',
    enDesc: 'Official Claude Messages API',
    apiFormat: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-6',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
    modelConfigs: {
      'claude-sonnet-4-6': {
        contextWindow: 200_000,
        maxTokens: 16_384,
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
        reasoningEffort: 'off',
        supportsVision: true,
        supportsTools: true,
        supportsJsonSchema: false,
        supportsWebSearch: false,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'deepseek',
    group: 'cloud',
    label: 'DeepSeek',
    zhDesc: 'DeepSeek-V3 / R1 推理模型',
    enDesc: 'DeepSeek-V3 & R1 reasoning models',
    apiFormat: 'openai-completions',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    modelConfigs: {
      'deepseek-chat': {
        contextWindow: 128_000,
        maxTokens: 8_192,
        reasoningEffort: 'off',
        supportsVision: false,
        supportsTools: true,
        supportsJsonSchema: true,
      },
      'deepseek-reasoner': {
        contextWindow: 128_000,
        maxTokens: 32_768,
        reasoningEffort: 'high',
        supportsVision: false,
        supportsTools: true,
        supportsJsonSchema: true,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'bigmodel',
    group: 'cloud',
    label: '智谱 BigModel',
    zhDesc: 'GLM-4 系列 OpenAI 兼容接口',
    enDesc: 'GLM-4 OpenAI-compatible endpoint',
    apiFormat: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-z1-air'],
    modelConfigs: {
      'glm-4-plus': {
        contextWindow: 128_000,
        maxTokens: 8_192,
        reasoningEffort: 'off',
        supportsVision: true,
        supportsTools: true,
      },
      'glm-z1-air': {
        contextWindow: 128_000,
        maxTokens: 16_384,
        reasoningEffort: 'high',
        supportsVision: false,
        supportsTools: true,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'dashscope',
    group: 'cloud',
    label: '通义千问 DashScope',
    zhDesc: 'Qwen 系列阿里云兼容模式',
    enDesc: 'Alibaba Cloud Qwen compatible mode',
    apiFormat: 'openai-completions',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3-coder-plus',
    models: ['qwen3-coder-plus', 'qwen-max'],
    modelConfigs: {
      'qwen3-coder-plus': {
        contextWindow: 1_000_000,
        maxTokens: 16_384,
        reasoningEffort: 'medium',
        supportsVision: false,
        supportsTools: true,
        supportsJsonSchema: true,
      },
      'qwen-max': {
        contextWindow: 128_000,
        maxTokens: 8_192,
        reasoningEffort: 'off',
        supportsVision: true,
        supportsTools: true,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'openrouter',
    group: 'cloud',
    label: 'OpenRouter',
    zhDesc: '统一聚合 Claude / GPT / Gemini',
    enDesc: 'Unified gateway for Claude, GPT & Gemini',
    apiFormat: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4.1', 'google/gemini-2.5-pro'],
    modelConfigs: {
      'anthropic/claude-sonnet-4': {
        contextWindow: 200_000,
        maxTokens: 16_384,
        reasoningEffort: 'medium',
        supportsVision: true,
        supportsTools: true,
      },
      'openai/gpt-4.1': {
        contextWindow: 1_000_000,
        maxTokens: 32_768,
        reasoningEffort: 'off',
        supportsVision: true,
        supportsTools: true,
      },
      'google/gemini-2.5-pro': {
        contextWindow: 1_000_000,
        maxTokens: 65_536,
        reasoningEffort: 'high',
        thinkingBudget: 16_384,
        supportsVision: true,
        supportsTools: true,
        supportsWebSearch: true,
      },
    },
    needsApiKey: true,
  },
  {
    id: 'ollama',
    group: 'local',
    label: 'Ollama',
    zhDesc: '本机一键运行开源模型',
    enDesc: 'Run open-source models locally',
    apiFormat: 'openai-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    models: ['qwen2.5-coder:7b'],
    modelConfigs: {
      'qwen2.5-coder:7b': {
        contextWindow: 32_768,
        maxTokens: 8_192,
        reasoningEffort: 'off',
        supportsVision: false,
        supportsTools: true,
      },
    },
    needsApiKey: false,
  },
  {
    id: 'lmstudio',
    group: 'local',
    label: 'LM Studio',
    zhDesc: '本机图形化模型推理服务',
    enDesc: 'Local desktop inference server',
    apiFormat: 'openai-completions',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'qwen2.5-coder-7b-instruct',
    models: ['qwen2.5-coder-7b-instruct'],
    modelConfigs: {
      'qwen2.5-coder-7b-instruct': {
        contextWindow: 32_768,
        maxTokens: 8_192,
        reasoningEffort: 'off',
        supportsVision: false,
        supportsTools: true,
      },
    },
    needsApiKey: false,
  },
];

export function isLocalEndpoint(url?: string): boolean {
  return Boolean(url && /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(url));
}

export function formatTokenCount(tokens?: number): string {
  if (!tokens || !Number.isFinite(tokens)) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}
