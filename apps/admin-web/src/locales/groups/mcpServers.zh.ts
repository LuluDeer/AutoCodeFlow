// i18n 分组词条（zh）——单元 `mcpServers`：入站 MCP 服务器管理面（外部团队 MCP 服务器登记、
// 连接诊断、工具清单缓存与手动试调）。
//
// 状态等值域由后端封闭枚举收口，前端只做展示映射，不另造词表。

export default {
  'mcpServers.title': 'MCP 服务器',
  'mcpServers.subtitle':
    '登记外部团队的 MCP 服务器（Streamable HTTP），测试连接、刷新工具清单并手动试调；Agent 经桥接工具调用这些外部工具',
  'mcpServers.create': '登记服务器',
  'mcpServers.loadFail': '加载 MCP 服务器列表失败',
  'mcpServers.metaHint':
    '仅 ADMIN 可见；Bearer Token 以密文存储，页面不回显明文',

  'mcpServers.colName': '名称 / 端点',
  'mcpServers.colEnabled': '启用',
  'mcpServers.colStatus': '连接状态',
  'mcpServers.colToolCount': '工具数',
  'mcpServers.colLastConnected': '最近连接',
  'mcpServers.colToken': '凭据',
  'mcpServers.colActions': '操作',

  'mcpServers.statusDisconnected': '未连接',
  'mcpServers.statusConnecting': '连接中',
  'mcpServers.statusConnected': '已连接',
  'mcpServers.statusError': '连接失败',
  'mcpServers.lastErrorTag': '失败原因',
  'mcpServers.hasToken': '已配置 Token',

  'mcpServers.actionConnect': '测试并刷新工具',
  'mcpServers.actionTools': '工具明细',
  'mcpServers.actionInvoke': '手动试调',
  'mcpServers.actionEdit': '编辑',

  'mcpServers.deleteConfirm':
    '确定删除该 MCP 服务器吗？对应的保存凭据也会一并清理。',
  'mcpServers.deleteSuccess': '已删除',
  'mcpServers.deleteFail': '删除失败',
  'mcpServers.enabledUpdated': '启用状态已更新',
  'mcpServers.enabledUpdateFail': '更新启用状态失败',
  'mcpServers.connectSuccess': '连接成功，共拉取 {{count}} 个工具',
  'mcpServers.connectFail': '连接失败',

  'mcpServers.createTitle': '登记 MCP 服务器',
  'mcpServers.editTitle': '编辑 MCP 服务器',
  'mcpServers.save': '保存',
  'mcpServers.fieldName': '名称',
  'mcpServers.fieldRequired': '必填项',
  'mcpServers.fieldTooLong': '长度超出上限',
  'mcpServers.namePlaceholder': '如 jira、内部知识库',
  'mcpServers.fieldUrl': 'Streamable HTTP 端点',
  'mcpServers.urlProtocolHint': '仅支持 http:// 或 https://',
  'mcpServers.fieldToken': 'Bearer Token',
  'mcpServers.tokenKeepHint': '留空表示保留原有 Token，不会覆盖',
  'mcpServers.tokenPlaceholderEdit': '留空不修改',
  'mcpServers.tokenPlaceholderCreate': '可选，保存为密文',
  'mcpServers.fieldEnabled': '启用',
  'mcpServers.fieldAllowPrivate': '允许私网 / 回环目标',
  'mcpServers.privateRiskTitle': '私网访问风险',
  'mcpServers.privateRiskDesc':
    '开启后允许访问内网与本机地址；云元数据地址（169.254.0.0/16）仍被恒拒。仅在明确需要本机 MCP 时开启。',
  'mcpServers.createSuccess': '已登记 MCP 服务器',
  'mcpServers.updateSuccess': '已保存修改',
  'mcpServers.saveFail': '保存失败',

  'mcpServers.toolsTitle': '工具明细 · {{name}}',
  'mcpServers.toolsEmpty': '尚未拉取到工具，请先「测试并刷新工具」',
  'mcpServers.schemaNoProps': '该工具无显式参数',
  'mcpServers.colPropName': '参数名',
  'mcpServers.colPropType': '类型',
  'mcpServers.colPropRequired': '必填',
  'mcpServers.colPropDesc': '说明',

  'mcpServers.invokeTitle': '手动试调 · {{name}}',
  'mcpServers.toolSelectPlaceholder': '选择要调用的工具',
  'mcpServers.argsObjectHint': '参数必须是 JSON 对象（不能是数组或 null）',
  'mcpServers.argsJsonInvalid': '参数不是合法 JSON',
  'mcpServers.invokeFail': '试调失败',
  'mcpServers.invokeOk': '远端返回正常',
  'mcpServers.invokeIsError': '远端返回错误',
  'mcpServers.invokeTruncated': '结果已截断',
  'mcpServers.invokeRun': '调用',
};
