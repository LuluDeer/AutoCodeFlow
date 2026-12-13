// i18n 分组词条（zh）——单元 `nodes`。
// 单一事实源：本文件；新增词条写在这里，勿写回 zh.ts（barrel 只做合并）。

export default {
  'nodes.title': '节点管理',
  'nodes.description': '管理设备节点的心跳、归属、能力形态与生命周期状态。',
  'nodes.refresh': '刷新',
  'nodes.filter.status': '状态筛选',
  'nodes.total': '共 {{total}} 个节点',
  'nodes.empty': '暂无节点',
  'nodes.loadFail': '节点列表加载失败',

  'nodes.client.description': '查看已登记的桌面设备、在线状态和最近心跳。',
  'nodes.client.openWorkbench': '打开工作台',
  'nodes.client.emptyAdmin': '暂无客户端员工',
  'nodes.client.emptyMine': '使用此账号登录桌面端后，设备会自动登记。',
  'nodes.client.loadFail': '客户端设备加载失败',
  'nodes.client.fingerprint': '指纹末 8 位',
  'nodes.client.ownerId': '用户 #{{id}}',
  'nodes.client.ownerUnknown': '无归属',
  'nodes.client.notDispatchable': '{{status}} · 不可派发',

  'nodes.status.online': '在线',
  'nodes.status.offline': '离线',
  'nodes.status.orphaned': '待回收',
  'nodes.status.revoked': '已吊销',
  'nodes.profile.personal': '个人',
  'nodes.profile.shared': '共享',

  'nodes.col.status': '状态',
  'nodes.col.deviceFingerprint': '设备指纹',
  'nodes.col.capabilityProfile': '能力形态',
  'nodes.col.ownerUserId': '归属用户',
  'nodes.col.lastHeartbeatAt': '最近心跳',
  'nodes.col.clientVersion': '客户端版本',
  'nodes.col.executorId': '执行器 ID',
  'nodes.col.actions': '操作',

  'nodes.orphan': '标记 orphaned',
  'nodes.orphanConfirmTitle': '确认将该节点标记为 orphaned？',
  'nodes.orphanConfirmDesc': '标记后该节点将立即停止接收新任务，但节点记录保留，可随后吊销。',
  'nodes.orphanOk': '标记 orphaned',
  'nodes.orphanCancel': '取消',
  'nodes.orphanDone': '节点已标记为 orphaned',
  'nodes.orphanFail': '标记节点失败',

  'nodes.revoke': '吊销',
  'nodes.revokeConfirmTitle': '确认吊销该节点？',
  'nodes.revokeConfirmDesc': '吊销不可恢复：设备凭据立即失活，重新注册需管理员审批。',
  'nodes.revokeOk': '吊销',
  'nodes.revokeCancel': '取消',
  'nodes.revokeDone': '节点已吊销',
  'nodes.revokeFail': '吊销节点失败',
};
