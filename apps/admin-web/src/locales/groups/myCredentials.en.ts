// i18n group (en) — unit `myCredentials`: personal credential vault (third-party
// OAuth / API keys / account credentials).
//
// Subject kinds and credential kinds are closed enums on the backend; the frontend
// only maps them for display and does not maintain a second vocabulary.

export default {
  'myCredentials.title': 'My credential vault',
  'myCredentials.subtitle':
    'Manage your third-party OAuth, API key and account credentials, and which subjects and hosts may use them',
  'myCredentials.refresh': 'Refresh',
  'myCredentials.create': 'New credential',
  'myCredentials.loading': 'Loading credentials…',
  'myCredentials.loadFail': 'Failed to load credentials',
  'myCredentials.empty': 'No credentials saved yet',
  'myCredentials.count': '{{count}} credential(s)',

  'myCredentials.kindAll': 'All kinds',
  'myCredentials.statusAll': 'All statuses',
  'myCredentials.colName': 'Name',
  'myCredentials.colKind': 'Kind',
  'myCredentials.colScopes': 'Provider scopes',
  'myCredentials.colStatus': 'Status',
  'myCredentials.colUpdatedAt': 'Last updated',
  'myCredentials.colVersion': 'Version',
  'myCredentials.colActions': 'Actions',

  'myCredentials.statusActive': 'Active',
  'myCredentials.statusRevoked': 'Revoked',
  'myCredentials.statusExpired': 'Expired',
  'myCredentials.refreshFailed': 'Refresh failed',
  'myCredentials.lastUsedAt': 'Last used {{time}}',

  'myCredentials.kind.oauth2': 'OAuth2',
  'myCredentials.kind.api_key': 'API Key',
  'myCredentials.kind.basic': 'Basic',

  'myCredentials.actionRotate': 'Rotate',
  'myCredentials.actionGrants': 'Grants',
  'myCredentials.actionRevoke': 'Revoke',

  // New credential modal
  'myCredentials.createTitle': 'New credential',
  'myCredentials.createSubtitle':
    'Plaintext fields appear only in this submit request; they are encrypted on write. The list and responses show masks only, never plaintext.',
  'myCredentials.createSubmit': 'Create',
  'myCredentials.createSuccess': 'Credential created',
  'myCredentials.createFail': 'Failed to create credential',
  'myCredentials.fieldProviderKey': 'Provider key',
  'myCredentials.providerKeyPlaceholder': 'e.g. jira / smtp / openai',
  'myCredentials.fieldLabel': 'Label',
  'myCredentials.labelPlaceholder':
    'Distinguish work account / personal account under the same provider',
  'myCredentials.fieldKind': 'Kind',
  'myCredentials.fieldScopes': 'Provider scopes (optional)',
  'myCredentials.scopesPlaceholder': 'Press Enter to add, e.g. read:issue',
  'myCredentials.fieldExpiresAt': 'Expires at (optional)',
  'myCredentials.expiresAtPlaceholder': 'Leave empty to not expire by time',
  'myCredentials.advancedJson': 'Advanced: JSON editor',
  'myCredentials.advancedJsonHint':
    'Flat key-value pairs, all values strings; merged with the fields above, JSON wins on duplicate keys.',
  'myCredentials.advancedJsonPlaceholder': '{"refreshToken": "..."}',
  'myCredentials.fieldRequired': 'This field is required',
  'myCredentials.fieldTooLong': 'Value exceeds length limit',
  'myCredentials.fieldUsername': 'Username / account',
  'myCredentials.fieldPassword': 'Password / secret',
  'myCredentials.fieldKey': 'API key / secret',
  'myCredentials.fieldHeader': 'Header (optional)',
  'myCredentials.fieldRefreshToken': 'Refresh token',
  'myCredentials.fieldGeneric': 'Field',
  'myCredentials.secretPlaceholder':
    'Enter plaintext; it is never shown again after submit',
  'myCredentials.textPlaceholder': 'Enter field value',
  'myCredentials.jsonInvalid': 'Invalid JSON; fix it before submitting',
  'myCredentials.payloadRequired': 'Fill in at least one credential field',

  // Rotate modal
  'myCredentials.rotateTitle': 'Rotate credential',
  'myCredentials.rotateHint':
    'The plaintext fields are replaced in full; the old values are discarded, version increments by 1, and revoked credentials cannot be rotated.',
  'myCredentials.currentVersion': 'Current version v{{version}}',
  'myCredentials.rotateSubmit': 'Confirm rotate',
  'myCredentials.rotateSuccess': 'Credential rotated',
  'myCredentials.rotateFail': 'Failed to rotate credential',
  'myCredentials.expiresAtRotateHint':
    'Leave empty to keep the original expiry',

  // Grants drawer
  'myCredentials.grantsTitle': 'Grants · {{label}}',
  'myCredentials.grantsSubtitle':
    'Limit which subjects may use this credential and which hosts they may reach.',
  'myCredentials.grantsCount': '{{count}} grant(s)',
  'myCredentials.fieldSubjectKind': 'Subject kind',
  'myCredentials.subjectKind.user': 'User',
  'myCredentials.subjectKind.employee': 'Employee',
  'myCredentials.subjectKind.agent_session': 'Agent session',
  'myCredentials.fieldSubjectId': 'Subject ID',
  'myCredentials.subjectIdHint':
    'user: numeric user ID; employee / agent_session: UUID',
  'myCredentials.subjectIdPlaceholder': 'Enter subject ID',
  'myCredentials.fieldAllow': 'Host allowlist',
  'myCredentials.allowHint':
    'Each entry host[:port] or http(s)://host[:port]; press Enter to add, at least one',
  'myCredentials.allowPlaceholder':
    'e.g. jira.example.com, https://api.example.com:8443',
  'myCredentials.fieldGrantExpiresAt': 'Grant expiry (optional)',
  'myCredentials.addGrant': 'Issue grant',
  'myCredentials.grantEmpty': 'No grants issued yet',
  'myCredentials.colSubject': 'Subject',
  'myCredentials.colAllow': 'Host allowlist',
  'myCredentials.colGrantExpiresAt': 'Grant expiry',
  'myCredentials.grantRevoked': 'Revoked',
  'myCredentials.grantExpired': 'Expired',
  'myCredentials.actionRevokeGrant': 'Revoke grant',
  'myCredentials.grantRevokeConfirmTitle': 'Revoke the grant for {{subject}}?',
  'myCredentials.grantRevokeConfirmBody':
    'After revocation the subject can no longer use this credential; a new grant is required to restore access.',
  'myCredentials.grantRevokeDone': 'Grant revoked',
  'myCredentials.grantRevokeFail': 'Failed to revoke grant',
  'myCredentials.grantAddSuccess': 'Grant issued',
  'myCredentials.grantAddFail': 'Failed to issue grant',
  'myCredentials.hostsRequired': 'Add at least one allowlist entry',

  // Revoke credential
  'myCredentials.revokeConfirmTitle': 'Revoke credential "{{label}}"?',
  'myCredentials.revokeConfirmBody':
    'Revocation is final and cannot be undone; this credential and its existing grants stop working immediately.',
  'myCredentials.revokeDone': 'Credential revoked',
  'myCredentials.revokeFail': 'Failed to revoke credential',
} as const;
