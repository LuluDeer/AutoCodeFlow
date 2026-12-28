// i18n 分组词条（zh）——单元 `assetTransfers`：转岗 / 离职资产移交（W4-4）。
// 扁平点分键；en 文件键集合必须与本文件 100% 一致。

export default {
  'assetTransfers.title': '资产移交',
  'assetTransfers.subtitle':
    '转岗 / 离职时把业务资产归属移交给接收人：先盘点预览，发起后待接收人确认，确认时按快照逐项过户',

  'assetTransfers.tab.pending': '待我确认',
  'assetTransfers.tab.records': '移交记录',

  'assetTransfers.action.create': '发起移交',
  'assetTransfers.action.preview': '预览资产',
  'assetTransfers.action.confirm': '确认接收',
  'assetTransfers.action.reject': '拒绝',
  'assetTransfers.action.cancel': '取消',
  'assetTransfers.action.refresh': '刷新',

  'assetTransfers.field.from': '原持有人',
  'assetTransfers.field.to': '接收人',
  'assetTransfers.field.initiator': '发起人',
  'assetTransfers.field.reason': '移交原因',
  'assetTransfers.field.status': '状态',
  'assetTransfers.field.createdAt': '发起时间',
  'assetTransfers.field.items': '资产明细',
  'assetTransfers.field.result': '实际过户',

  'assetTransfers.placeholder.from': '选择原持有人',
  'assetTransfers.placeholder.to': '选择接收人',
  'assetTransfers.placeholder.reason': '填写移交原因，如转岗 / 离职交接',

  'assetTransfers.status.pending_confirmation': '待确认',
  'assetTransfers.status.confirmed': '已确认',
  'assetTransfers.status.cancelled': '已取消',

  'assetTransfers.preview.empty': '暂无可移交的业务资产',
  'assetTransfers.preview.summary': '共 {{count}} 类 / {{total}} 项资产',

  'assetTransfers.modal.createTitle': '发起资产移交',
  'assetTransfers.modal.confirmSubmit': '发起移交',
  'assetTransfers.modal.cancel': '取消',

  'assetTransfers.confirm.popconfirm':
    '确认接收后将按下列资产明细过户给接收人，是否继续？',
  'assetTransfers.reject.popconfirm':
    '拒绝后该移交单关闭、资产保持原归属，是否继续？',
  'assetTransfers.cancel.popconfirm':
    '取消后该移交单关闭、资产保持原归属，是否继续？',

  'assetTransfers.success.created': '移交单已发起，等待接收人确认',
  'assetTransfers.success.confirmed': '已确认接收，资产过户完成',
  'assetTransfers.success.rejected': '已拒绝该移交单',
  'assetTransfers.success.cancelled': '移交单已取消',

  'assetTransfers.item.kind.kb_doc': '知识库文档',
  'assetTransfers.item.kind.event_subscription': '事件订阅',
  'assetTransfers.item.kind.task_template': '任务模板',
  'assetTransfers.item.kind.sop': 'SOP',

  'assetTransfers.column.count': '数量',
  'assetTransfers.result.affected': '过户 {{affected}} 项',

  'assetTransfers.empty.records': '暂无移交记录',
  'assetTransfers.empty.pending': '暂无可待确认的移交',
  'assetTransfers.user.unknown': '未知用户',
};
