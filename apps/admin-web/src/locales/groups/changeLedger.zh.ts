// i18n 分组词条（zh）——单元 `changeLedger`：资产变更 diff 时间线与安全回滚（W4-9）。
// 扁平点分键；en 文件键集合必须与本文件 100% 一致。

export default {
  'changeLedger.title': '变更账本',
  'changeLedger.subtitle':
    '知识库文章与系统配置的变更时间线：查看字段级 diff，管理员可按白名单安全回滚',

  'changeLedger.filter.all': '全部',
  'changeLedger.filter.assetId': '资产标识',
  'changeLedger.filter.refresh': '刷新',

  'changeLedger.assetType.kb_article': '知识库文章',
  'changeLedger.assetType.system_config': '系统配置',

  'changeLedger.action.create': '创建',
  'changeLedger.action.update': '更新',
  'changeLedger.action.rollback': '回滚',

  'changeLedger.field.actor': '操作人：{{id}}',
  'changeLedger.field.reason': '原因：{{reason}}',
  'changeLedger.field.diff': '字段级变更',

  'changeLedger.diff.field': '字段',
  'changeLedger.diff.type': '类型',
  'changeLedger.diff.before': '变更前',
  'changeLedger.diff.after': '变更后',
  'changeLedger.diff.added': '新增',
  'changeLedger.diff.removed': '移除',
  'changeLedger.diff.changed': '修改',
  'changeLedger.diff.empty': '无字段级差异',

  'changeLedger.badge.rolledBack': '已被回滚',
  'changeLedger.badge.rollbackEntry': '回滚事件',

  'changeLedger.button.rollback': '回滚此变更',

  'changeLedger.modal.title': '回滚变更',
  'changeLedger.modal.risk':
    '回滚将把该资产内容恢复到本次变更之前的状态；敏感凭据类配置不在可回滚范围。',
  'changeLedger.modal.targetAssetVersion': '将回滚到内容版本 v{{version}}（本次变更之前的内容）',
  'changeLedger.modal.targetLedgerVersion': '将回滚到账本版本 v{{version}}（本次变更之前的状态）',
  'changeLedger.modal.reason': '回滚原因（可选，不夹带凭据 / 密钥）',
  'changeLedger.modal.submit': '确认回滚',
  'changeLedger.modal.cancel': '取消',
  'changeLedger.modal.diverged':
    '资产已有后续修改，回滚将覆盖这些后续改动；确认请再次提交。',
  'changeLedger.modal.divergedConfirm': '确认覆盖并回滚',
  'changeLedger.modal.divergedSummary':
    '当前账本条目 {{id}}（资产 {{assetId}}）已有后续修改；后端未返回当前版本或差异摘要。',
  'changeLedger.modal.divergedUnknown': '未知',
  'changeLedger.modal.divergedDetail':
    '当前版本 {{currentVersion}}，将回滚到目标版本 {{targetVersion}}（账本版本 {{ledgerVersion}}）；最近变更 {{updatedAt}}，最近回滚 {{rolledBackAt}}。仅展示元数据，不含资产正文。',
  'changeLedger.modal.reloadLatest': '重载最新',

  'changeLedger.rollback.success': '回滚成功',

  'changeLedger.empty.list': '暂无变更记录',
};
