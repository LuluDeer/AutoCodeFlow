/** W4-1：稳定模型别名封闭值（与后端 LLM_GATEWAY_ALIAS_KEYS 对齐）。 */
export const LLM_ALIAS_KEYS = ['fast', 'balanced', 'reasoning'] as const;

/** 台账状态封闭值（与后端 CHECK 对齐）。 */
export const LLM_LOG_STATUSES = ['ok', 'error', 'denied', 'rate_limited'] as const;
