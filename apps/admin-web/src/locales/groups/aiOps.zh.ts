// i18n 分组词条（zh）——单元 `aiOps`。扁平 dotted key，与 en 键集合一致。
export default {
  'aiOps.title': 'AI 运维（配额 · Key 池 · 健康看板）',
  'aiOps.description':
    '调用前配额闸与消耗台账、Provider 多 Key 池轮换、健康冷却与近窗口用量聚合看板。管理面只展示 Key 指纹与掩码，不回显明文。',
  'aiOps.tab.health': '健康看板',
  'aiOps.tab.keys': '多 Key 池',
  'aiOps.tab.quota': '配额与台账',

  'aiOps.refresh': '刷新',
  'aiOps.probe': '主动探测',
  'aiOps.probeDone': '探测完成，健康状态已回写',
  'aiOps.loadFailed': '加载失败',
  'aiOps.empty': '暂无数据',

  'aiOps.purposes.analysis': '分析',
  'aiOps.purposes.agent': 'Agent 推理',
  'aiOps.purposes.video': '视频理解',

  // ── 健康看板 ────────────────────────────────────────────────────────
  'aiOps.health.col.provider': 'Provider',
  'aiOps.health.col.health': '冷却状态',
  'aiOps.health.col.keyPool': 'Key 池（健康/总数 · 冷却）',
  'aiOps.health.col.usage': '近 1 小时用量',
  'aiOps.health.calls': '调用次数',
  'aiOps.health.successRate': '成功',
  'aiOps.health.avgTokens': '平均 token',
  'aiOps.health.avgLatency': '平均延迟',
  'aiOps.health.cooled': '冷却中',

  'aiOps.keys.status.healthy': '健康',
  'aiOps.keys.status.cooled': '冷却中',

  // ── 多 Key 池 ────────────────────────────────────────────────────────
  'aiOps.keys.selectProvider': '选择 Provider',
  'aiOps.keys.col.fingerprint': '指纹',
  'aiOps.keys.col.mask': '掩码',
  'aiOps.keys.col.status': '状态',
  'aiOps.keys.col.calls': '调用 / 失败',
  'aiOps.keys.col.lastSuccess': '最近成功',
  'aiOps.keys.col.actions': '操作',
  'aiOps.keys.addDraft': '新增 Key（每行一把，或用逗号分隔；保存时整体替换当前池）',
  'aiOps.keys.save': '保存 Key 池',
  'aiOps.keys.saved': 'Key 池已保存',
  'aiOps.keys.reset': '重置冷却',
  'aiOps.keys.resetAll': '重置全部冷却',
  'aiOps.keys.empty': '该 Provider 暂无 Key',
  'aiOps.keys.removeConfirm': '确定删除这把 Key？',

  // ── 配额规则 ─────────────────────────────────────────────────────────
  'aiOps.quota.col.purpose': '用途',
  'aiOps.quota.col.scope': '作用域',
  'aiOps.quota.col.period': '周期',
  'aiOps.quota.col.tokenBudget': '已用 / token 预算',
  'aiOps.quota.col.remaining': '剩余 token',
  'aiOps.quota.col.enabled': '启用',
  'aiOps.quota.col.actions': '操作',
  'aiOps.quota.add': '新增规则',
  'aiOps.quota.edit': '编辑',
  'aiOps.quota.deleteConfirm': '确定删除这条配额规则？',
  'aiOps.quota.ruleSaved': '配额规则已保存',
  'aiOps.quota.ruleDeleted': '配额规则已删除',

  'aiOps.quota.scope.purpose': '用途全局',
  'aiOps.quota.scope.user': '调用方',
  'aiOps.quota.scope.provider': '端点',

  'aiOps.quota.period.day': '按天',
  'aiOps.quota.period.month': '按月',

  'aiOps.quota.form.title': '配额规则',
  'aiOps.quota.form.targetId': '目标 ID（调用方 id 或 provider id）',
  'aiOps.quota.form.tokenBudget': 'token 预算（>0）',
  'aiOps.quota.form.callBudgetOptional': '调用次数预算（可选，>0）',
  'aiOps.quota.form.enabled': '启用',
  'aiOps.quota.form.ok': '保存',
  'aiOps.quota.form.cancel': '取消',

  // ── 台账 ────────────────────────────────────────────────────────────
  'aiOps.ledger.title': '最近消耗台账',
  'aiOps.ledger.col.time': '时间',
  'aiOps.ledger.col.purpose': '用途',
  'aiOps.ledger.col.provider': 'Provider',
  'aiOps.ledger.col.model': '模型',
  'aiOps.ledger.col.status': '状态',
  'aiOps.ledger.col.tokens': '输入+输出（缓存）',
  'aiOps.ledger.col.latency': '延迟',
  'aiOps.ledger.col.errorKind': '错误类别',
  'aiOps.ledger.status.succeeded': '成功',
  'aiOps.ledger.status.failed': '失败',
  'aiOps.ledger.status.quota_rejected': '配额拦截',

  // ── 探测结果 ─────────────────────────────────────────────────────────
  'aiOps.probe.title': '主动探测结果',
  'aiOps.probe.col.provider': 'Provider',
  'aiOps.probe.col.ok': '结果',
  'aiOps.probe.col.message': '信息',
  'aiOps.probe.col.latency': '延迟',
};
