// i18n 分组词条（en）——单元 `scim`（W16-3 SCIM 2.0 目录同步）。

export default {
  'scim.title': 'SCIM Directory Sync',
  'scim.description':
    'Manage access tokens and sync status for user and group provisioning via SCIM 2.0.',
  'scim.status.title': 'Sync Status Overview',
  'scim.status.baseUrl': 'SCIM Base URL',
  'scim.status.authScheme': 'Authentication Scheme',
  'scim.status.capabilities': 'Supported Capabilities',
  'scim.status.capabilityValues':
    'User and group sync, filter queries, and PATCH updates (including active=false soft disable).',
  'scim.status.usersTotal': 'Total Users',
  'scim.status.usersActive': 'Active Users',
  'scim.status.externalBound': 'External IDs Bound',
  'scim.status.groupsTotal': 'Synced Groups',
  'scim.status.lastUsedAt': 'Last Token Usage',
  'scim.status.never': 'Never used',
  'scim.status.refresh': 'Refresh Status',
  'scim.tokens.title': 'SCIM Tokens',
  'scim.tokens.create': 'Generate Token',
  'scim.tokens.name': 'Name',
  'scim.tokens.prefix': 'Prefix',
  'scim.tokens.status': 'Status',
  'scim.tokens.enabled': 'Enabled',
  'scim.tokens.revoked': 'Revoked',
  'scim.tokens.lastUsedAt': 'Last Used',
  'scim.tokens.createdAt': 'Created At',
  'scim.tokens.actions': 'Actions',
  'scim.tokens.rotate': 'Rotate',
  'scim.tokens.revoke': 'Revoke',
  'scim.tokens.revokeCancel': 'Cancel',
  'scim.tokens.createConfirm': 'Generate',
  'scim.tokens.rotateConfirm': 'Rotate',
  'scim.tokens.revokeConfirm':
    'Revoke this token? Directory sync using it will stop immediately.',
  'scim.tokens.createTitle': 'Generate SCIM Token',
  'scim.tokens.rotateTitle': 'Rotate SCIM Token',
  'scim.tokens.nameLabel': 'Token Name',
  'scim.tokens.nameRequired': 'Please enter a token name',
  'scim.tokens.namePlaceholder': 'e.g. Corporate IdP directory sync',
  'scim.tokens.empty': 'No SCIM tokens yet',
  'scim.secret.title': 'Save the Token Now',
  'scim.secret.warning':
    'The token plaintext is shown only once and cannot be retrieved after closing.',
  'scim.secret.usageTip':
    'Configure your identity provider with the SCIM base URL above and this Bearer token.',
  'scim.secret.copy': 'Copy Token',
  'scim.secret.copied': 'Token copied to clipboard',
  'scim.secret.close': 'I have saved it',
  'scim.feedback.loadFailed': 'Failed to load SCIM settings',
  'scim.feedback.createSuccess': 'Token generated',
  'scim.feedback.rotateSuccess': 'Token rotated; save the new token',
  'scim.feedback.revokeSuccess': 'Token revoked',
  'scim.feedback.actionFailed': 'SCIM token operation failed',
  'scim.guide.title': 'Setup Guide',
  'scim.guide.step1':
    'Step 1: Generate a SCIM Bearer token and store its plaintext securely.',
  'scim.guide.step2':
    'Step 2: Enter the base URL and Bearer authentication in your identity provider SCIM settings.',
  'scim.guide.step3':
    'Step 3: Push active=false to deactivate users; accounts and active sessions are revoked.',
} as const;
