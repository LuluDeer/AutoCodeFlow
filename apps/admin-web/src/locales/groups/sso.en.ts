// i18n 分组词条（en）——单元 `sso`。
// 由 i18n 分包生成：键与值原样搬运自拆分前的 locales/en.ts 合并字典，
// 未改写任何用户可见文案。新增词条请直接写进对应单元文件（勿再写回 zh.ts/en.ts）。

export default {
  'sso.backToLogin': 'Back to login',
  'sso.completing': 'Completing sign-in…',
  'sso.error.disabled': 'This account has been disabled.',
  'sso.error.generic': 'Single sign-on failed. Please retry or contact your administrator.',
  'sso.error.idp.accessDenied': 'You cancelled the authorization at your identity provider (IdP). If this was not you, check your account and try again.',
  'sso.error.idp.consentRequired': 'Your identity provider requires consent. Please start SSO again.',
  'sso.error.idp.interactionRequired': 'Your identity provider requires additional interaction (e.g. MFA). Please start SSO again.',
  'sso.error.idp.invalidScope': 'The requested SSO scope was rejected by your identity provider. Contact your administrator.',
  'sso.error.idp.loginRequired': 'Your identity provider requires you to sign in again. Please start SSO again.',
  'sso.error.idp.serverError': 'Your identity provider reported an internal error. Retry later or contact your administrator.',
  'sso.error.idp.unavailable': 'Your identity provider is temporarily unavailable. Please retry later.',
  'sso.error.idpUnknown': 'Single sign-on failed (identity provider returned: {{code}}). Please retry or contact your administrator.',
  'sso.error.missing': 'Callback parameters are missing. Please start from the login page.',
  'sso.error.nonce': 'Security check failed (session mismatch). Please start SSO again.',
  'sso.error.notLinked': 'This enterprise account is not linked to any platform account. Ask an administrator to create a matching username, or enable auto-provisioning.',
  'sso.error.signature': 'The credential from your identity provider failed validation. Contact your administrator.',
  'sso.error.state': 'Your sign-in session expired or is invalid. Please start SSO again.',
  'sso.title': 'Single Sign-On',
} as const;
