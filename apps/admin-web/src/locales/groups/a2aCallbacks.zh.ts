// i18n 分组词条（zh）——单元 `a2aCallbacks`。
// A2A 出站回调管理页：投递记录、回调配置、新建表单与连通性测试。
// 新增词条请写进本文件（勿再写回 zh.ts/en.ts），键集合与 a2aCallbacks.en.ts 保持一致。

export default {
  'a2aCallbacks.page.title': 'A2A 出站回调',
  'a2aCallbacks.page.subtitle':
    '管理 A2A 任务的出站回调订阅、签名投递账本与手动重投',
  'a2aCallbacks.refresh': '刷新',
  'a2aCallbacks.loadFail': '加载失败，请稍后重试',
  'a2aCallbacks.count': '共 {{count}} 条',

  'a2aCallbacks.tab.deliveries': '投递记录',
  'a2aCallbacks.tab.configs': '回调配置',

  'a2aCallbacks.deliveries.empty': '暂无投递记录',
  'a2aCallbacks.configs.empty': '暂无回调配置',

  'a2aCallbacks.col.taskId': '任务 ID',
  'a2aCallbacks.col.event': '事件',
  'a2aCallbacks.col.status': '状态',
  'a2aCallbacks.col.attemptCount': '尝试次数',
  'a2aCallbacks.col.lastStatusCode': '最近状态码',
  'a2aCallbacks.col.nextAttemptAt': '下次重试',
  'a2aCallbacks.col.lastError': '最近错误',
  'a2aCallbacks.col.succeededAt': '成功时间',
  'a2aCallbacks.col.actions': '操作',
  'a2aCallbacks.col.callbackUrl': '回调地址',
  'a2aCallbacks.col.events': '订阅事件',
  'a2aCallbacks.col.enabled': '启用状态',
  'a2aCallbacks.col.source': '来源',
  'a2aCallbacks.col.createdAt': '创建时间',
  'a2aCallbacks.col.updatedAt': '更新时间',

  'a2aCallbacks.status.pending': '等待投递',
  'a2aCallbacks.status.delivering': '投递中',
  'a2aCallbacks.status.succeeded': '成功',
  'a2aCallbacks.status.dead': '已停用',

  'a2aCallbacks.enabled.on': '启用',
  'a2aCallbacks.enabled.off': '停用',
  'a2aCallbacks.source.apiKey': '外部 API Key 登记',
  'a2aCallbacks.source.user': '平台页面登记',

  'a2aCallbacks.redeliver.label': '手动重投',
  'a2aCallbacks.redeliver.busy': '重投中',
  'a2aCallbacks.redeliver.confirmTitle': '确认手动重投？',
  'a2aCallbacks.redeliver.confirmBody':
    '将该账本记录重置为待投递，并立即异步投递一次。',
  'a2aCallbacks.redeliver.okText': '重投',
  'a2aCallbacks.redeliver.submitted': '已提交重投',
  'a2aCallbacks.redeliver.fail': '重投失败',

  'a2aCallbacks.create.button': '新建回调',
  'a2aCallbacks.test.button': '测试 URL',

  'a2aCallbacks.form.createTitle': '新建回调配置',
  'a2aCallbacks.form.testTitle': '连通性测试',
  'a2aCallbacks.form.submit': '保存',
  'a2aCallbacks.form.testSubmit': '发送测试',
  'a2aCallbacks.form.created': '回调配置已创建',
  'a2aCallbacks.form.createFail': '创建回调配置失败',
  'a2aCallbacks.form.secretOnce': '签名密钥明文仅在本次返回，请妥善保存',

  'a2aCallbacks.form.field.taskId': '任务 ID',
  'a2aCallbacks.form.field.taskId.required': '请输入任务 ID',
  'a2aCallbacks.form.field.taskId.placeholder': 'A2A 任务句柄 ID',
  'a2aCallbacks.form.field.callbackUrl': '回调地址',
  'a2aCallbacks.form.field.callbackUrl.required': '请输入回调地址',
  'a2aCallbacks.form.field.callbackUrl.invalid': '请输入合法的 http/https 地址',
  'a2aCallbacks.form.field.secret': '签名密钥',
  'a2aCallbacks.form.field.secret.hint':
    '留空由平台生成随机密钥；明文仅创建时一次性返回',
  'a2aCallbacks.form.field.secret.placeholder': '可选，留空自动生成',
  'a2aCallbacks.form.field.events': '订阅事件',
  'a2aCallbacks.form.field.enabled': '启用',

  'a2aCallbacks.test.ok': '测试请求成功',
  'a2aCallbacks.test.fail': '测试失败',
  'a2aCallbacks.test.resultTitle': '状态码 {{status}} · 耗时 {{ms}} ms',
  'a2aCallbacks.test.statusCode': 'HTTP 状态码：{{status}}',
  'a2aCallbacks.test.durationMs': '耗时：{{ms}} ms',
};
