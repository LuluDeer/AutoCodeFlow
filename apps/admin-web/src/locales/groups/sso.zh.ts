// i18n 分组词条（zh）——单元 `sso`。
// 由 i18n 分包生成：键与值原样搬运自拆分前的 locales/zh.ts 合并字典，
// 未改写任何用户可见文案。新增词条请直接写进对应单元文件（勿再写回 zh.ts/en.ts）。

export default {
  'sso.backToLogin': '返回登录页',
  'sso.completing': '正在完成登录…',
  'sso.error.disabled': '该账号已被禁用',
  'sso.error.generic': '单点登录失败，请重试或联系管理员',
  'sso.error.idp.accessDenied': '您在身份提供方（IdP）侧取消了授权——如非本人操作，请检查账号状态后重试',
  'sso.error.idp.consentRequired': '身份提供方要求确认授权，请重新发起 SSO 登录',
  'sso.error.idp.interactionRequired': '身份提供方需要额外交互（如二次验证），请重新发起 SSO 登录',
  'sso.error.idp.invalidScope': 'SSO 请求的授权范围被身份提供方拒绝，请联系管理员检查 SSO 配置',
  'sso.error.idp.loginRequired': '身份提供方要求重新登录，请重新发起 SSO 登录',
  'sso.error.idp.serverError': '身份提供方内部错误，请稍后重试或联系管理员',
  'sso.error.idp.unavailable': '身份提供方暂时不可用，请稍后重试',
  'sso.error.idpUnknown': '单点登录失败（身份提供方返回：{{code}}），请重试或联系管理员',
  'sso.error.missing': '回调参数缺失，请从登录页重新发起',
  'sso.error.nonce': '安全校验未通过（会话不匹配），请重新发起 SSO 登录',
  'sso.error.notLinked': '当前企业账号未绑定任何平台账号——请联系管理员创建同名账号，或在系统配置中开启自动建号',
  'sso.error.signature': '身份提供方返回的凭据校验失败，请联系管理员检查 SSO 配置',
  'sso.error.state': '登录会话已失效或超时，请重新发起 SSO 登录',
  'sso.title': '单点登录',
} as const;
