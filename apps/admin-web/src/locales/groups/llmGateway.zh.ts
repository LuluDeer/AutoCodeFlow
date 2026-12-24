// i18n group (zh) — unit `llmGateway`: OpenAI 兼容网关管理面（模型别名 / Key 策略 / 调用台账）。
//
// 状态封闭值与后端 CHECK 一致；前端只做展示与提交，不维护第二套枚举词表。

export default {
  'llmGateway.title': 'LLM 网关',
  'llmGateway.description':
    'OpenAI 兼容网关：稳定模型别名、Key 模型白名单与每分钟速率策略、调用台账。',

  'llmGateway.tab.aliases': '模型别名',
  'llmGateway.tab.policies': 'Key 策略',
  'llmGateway.tab.capabilities': '模型能力',
  'llmGateway.tab.logs': '调用台账',

  // ── 模型别名 ──────────────────────────────────────────────────────────
  'llmGateway.aliases.hint':
    '别名指向注册表提供方与模型；别名可链式引用，保存时校验目标可用并检测别名环。',
  'llmGateway.aliases.save': '保存别名映射',
  'llmGateway.aliases.saved': '别名映射已保存',
  'llmGateway.aliases.providerPlaceholder': '注册表提供方标识',
  'llmGateway.aliases.modelPlaceholder': '模型名',
  'llmGateway.alias.fast': '快速',
  'llmGateway.alias.balanced': '均衡',
  'llmGateway.alias.reasoning': '推理',

  // ── Key 策略 ───────────────────────────────────────────────────────────
  'llmGateway.policies.hint':
    '按 API Key 配置模型白名单与每分钟调用限额；未配置策略的 Key 默认放行。',
  'llmGateway.policies.col.key': 'Key',
  'llmGateway.policies.col.allowedModels': '模型白名单',
  'llmGateway.policies.col.rateLimit': '每分钟限额',
  'llmGateway.policies.col.concurrency': '并发上限',
  'llmGateway.policies.col.enabled': '启用',
  'llmGateway.policies.expiresAt': '有效期至',
  'llmGateway.policies.col.actions': '操作',
  'llmGateway.policies.edit': '编辑',
  'llmGateway.policies.delete': '删除',
  'llmGateway.policies.deleteConfirm': '删除该 Key 的网关策略？删除后回落默认放行。',
  'llmGateway.policies.save': '保存策略',
  'llmGateway.policies.saved': '策略已保存',
  'llmGateway.policies.empty': '暂无 Key 策略',
  'llmGateway.policies.modelsPlaceholder': '输入模型名后回车添加，留空表示不限',
  'llmGateway.policies.rateLimitPlaceholder': '留空表示不限速',
  'llmGateway.policies.concurrencyPlaceholder': '留空表示不限并发',

  // ── 模型能力元数据 ──────────────────────────────────────────────────────
  'llmGateway.capabilities.hint':
    '按 providerId/model 登记上下文窗口与视觉支持；未登记的目标按保守放行处理。',
  'llmGateway.capabilities.col.provider': '提供方 / 模型',
  'llmGateway.capabilities.col.contextWindow': '上下文窗口',
  'llmGateway.capabilities.col.vision': '支持视觉',
  'llmGateway.capabilities.col.actions': '操作',
  'llmGateway.capabilities.providerPlaceholder': '提供方标识',
  'llmGateway.capabilities.modelPlaceholder': '模型名',
  'llmGateway.capabilities.windowPlaceholder': '留空表示未知',
  'llmGateway.capabilities.add': '添加条目',
  'llmGateway.capabilities.remove': '移除',
  'llmGateway.capabilities.save': '保存能力表',
  'llmGateway.capabilities.saved': '能力表已保存',
  'llmGateway.capabilities.empty': '暂无模型能力条目',

  // ── 调用台账 ──────────────────────────────────────────────────────────
  'llmGateway.logs.col.time': '时间',
  'llmGateway.logs.col.requested': '请求模型',
  'llmGateway.logs.col.resolved': '解析模型',
  'llmGateway.logs.col.status': '状态',
  'llmGateway.logs.col.tokens': 'Tokens',
  'llmGateway.logs.col.latency': '延迟',
  'llmGateway.logs.col.error': '错误码',
  'llmGateway.logs.status.ok': '成功',
  'llmGateway.logs.status.error': '上游失败',
  'llmGateway.logs.status.denied': '白名单拒绝',
  'llmGateway.logs.status.rate_limited': '限流拒绝',
  'llmGateway.logs.filter.status': '状态过滤',
  'llmGateway.logs.refresh': '刷新',
  'llmGateway.logs.empty': '暂无调用记录',
  'llmGateway.common.loadFailed': '加载失败',
};
