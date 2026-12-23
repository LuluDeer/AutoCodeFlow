// i18n 分组词条（zh）——单元 `myCredentials`：个人凭据保管库（第三方 OAuth / API Key / 账密）。
//
// 主体类型、凭据形态等值域由后端封闭枚举收口，前端只做展示映射，不另造词表。

export default {
  'myCredentials.title': '我的凭据保管库',
  'myCredentials.subtitle':
    '自助管理第三方 OAuth、API Key 与账密凭据，以及它们可被授权给哪些主体和主机',
  'myCredentials.refresh': '刷新',
  'myCredentials.create': '新建凭据',
  'myCredentials.loading': '正在加载凭据…',
  'myCredentials.loadFail': '加载凭据列表失败',
  'myCredentials.empty': '还没有保存任何凭据',
  'myCredentials.count': '共 {{count}} 条凭据',

  'myCredentials.kindAll': '全部类型',
  'myCredentials.statusAll': '全部状态',
  'myCredentials.colName': '名称',
  'myCredentials.colKind': '类型',
  'myCredentials.colScopes': '提供方范围',
  'myCredentials.colStatus': '状态',
  'myCredentials.colUpdatedAt': '最近更新',
  'myCredentials.colVersion': '版本',
  'myCredentials.colActions': '操作',

  'myCredentials.statusActive': '有效',
  'myCredentials.statusRevoked': '已撤销',
  'myCredentials.statusExpired': '已过期',
  'myCredentials.refreshFailed': '刷新失败',
  'myCredentials.lastUsedAt': '最近使用 {{time}}',

  'myCredentials.kind.oauth2': 'OAuth2',
  'myCredentials.kind.api_key': 'API Key',
  'myCredentials.kind.basic': '账密',

  'myCredentials.actionRotate': '轮换',
  'myCredentials.actionGrants': '授权管理',
  'myCredentials.actionRevoke': '撤销',

  // 新建凭据弹窗
  'myCredentials.createTitle': '新建凭据',
  'myCredentials.createSubtitle':
    '明文字段只在本次提交时出现在请求体里；落库即加密，列表与回显只显示掩码，不返回明文。',
  'myCredentials.createSubmit': '创建',
  'myCredentials.createSuccess': '凭据已创建',
  'myCredentials.createFail': '创建凭据失败',
  'myCredentials.fieldProviderKey': '提供方标识',
  'myCredentials.providerKeyPlaceholder': '如 jira / smtp / openai',
  'myCredentials.fieldLabel': '标签',
  'myCredentials.labelPlaceholder': '同一提供方下用来区分工作号 / 个人号',
  'myCredentials.fieldKind': '凭据形态',
  'myCredentials.fieldScopes': '提供方范围（可选）',
  'myCredentials.scopesPlaceholder': '输入后回车添加，如 read:issue',
  'myCredentials.fieldExpiresAt': '过期时间（可选）',
  'myCredentials.expiresAtPlaceholder': '留空 = 不按时间失效',
  'myCredentials.advancedJson': '高级：JSON 编辑',
  'myCredentials.advancedJsonHint':
    '扁平键值对，值均为字符串；与上方字段合并，同名字段以 JSON 为准。',
  'myCredentials.advancedJsonPlaceholder': '{"refreshToken": "..."}',
  'myCredentials.fieldRequired': '此项为必填',
  'myCredentials.fieldTooLong': '长度超出上限',
  'myCredentials.fieldUsername': '用户名 / 账号',
  'myCredentials.fieldPassword': '密码 / 口令',
  'myCredentials.fieldKey': 'API Key / 密钥',
  'myCredentials.fieldHeader': '承载头（可选）',
  'myCredentials.fieldRefreshToken': 'Refresh Token',
  'myCredentials.fieldGeneric': '字段',
  'myCredentials.secretPlaceholder': '输入明文，提交后不再回显',
  'myCredentials.textPlaceholder': '输入字段值',
  'myCredentials.jsonInvalid': 'JSON 格式不合法，请检查后再提交',
  'myCredentials.payloadRequired': '至少填写一个凭据字段',

  // 轮换弹窗
  'myCredentials.rotateTitle': '轮换凭据',
  'myCredentials.rotateHint':
    '整份替换明文字段，旧值当场作废；版本号 +1，已撤销的凭据不能轮换。',
  'myCredentials.currentVersion': '当前版本 v{{version}}',
  'myCredentials.rotateSubmit': '确认轮换',
  'myCredentials.rotateSuccess': '凭据已轮换',
  'myCredentials.rotateFail': '轮换凭据失败',
  'myCredentials.expiresAtRotateHint': '省略 = 沿用原有效期',

  // 授权抽屉
  'myCredentials.grantsTitle': '授权管理 · {{label}}',
  'myCredentials.grantsSubtitle':
    '限定这份凭据可以授给哪些主体、只允许访问哪些主机。',
  'myCredentials.grantsCount': '共 {{count}} 条授权',
  'myCredentials.fieldSubjectKind': '主体类型',
  'myCredentials.subjectKind.user': '用户',
  'myCredentials.subjectKind.employee': '数字员工',
  'myCredentials.subjectKind.agent_session': 'Agent 会话',
  'myCredentials.fieldSubjectId': '主体 ID',
  'myCredentials.subjectIdHint':
    'user 填十进制用户 ID；employee / agent_session 填 UUID',
  'myCredentials.subjectIdPlaceholder': '输入主体 ID',
  'myCredentials.fieldAllow': '主机白名单',
  'myCredentials.allowHint':
    '每项 host[:port] 或 http(s)://host[:port]；回车添加，至少一项',
  'myCredentials.allowPlaceholder':
    '如 jira.example.com、https://api.example.com:8443',
  'myCredentials.fieldGrantExpiresAt': '授权过期（可选）',
  'myCredentials.addGrant': '签发授权',
  'myCredentials.grantEmpty': '还没有签发任何授权',
  'myCredentials.colSubject': '主体',
  'myCredentials.colAllow': '主机白名单',
  'myCredentials.colGrantExpiresAt': '授权过期',
  'myCredentials.grantRevoked': '已撤销',
  'myCredentials.grantExpired': '已过期',
  'myCredentials.actionRevokeGrant': '撤销授权',
  'myCredentials.grantRevokeConfirmTitle': '撤销对 {{subject}} 的授权？',
  'myCredentials.grantRevokeConfirmBody':
    '撤销后该主体不能再使用这份凭据；如需恢复须重新签发。',
  'myCredentials.grantRevokeDone': '授权已撤销',
  'myCredentials.grantRevokeFail': '撤销授权失败',
  'myCredentials.grantAddSuccess': '授权已签发',
  'myCredentials.grantAddFail': '签发授权失败',
  'myCredentials.hostsRequired': '至少填写一个主机白名单项',

  // 撤销凭据
  'myCredentials.revokeConfirmTitle': '撤销凭据「{{label}}」？',
  'myCredentials.revokeConfirmBody':
    '撤销是终态，不能恢复；该凭据及其已有授权将立即失效。',
  'myCredentials.revokeDone': '凭据已撤销',
  'myCredentials.revokeFail': '撤销凭据失败',
} as const;
