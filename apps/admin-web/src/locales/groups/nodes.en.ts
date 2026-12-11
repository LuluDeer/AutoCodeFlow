// i18n 分组词条（en）——单元 `nodes`。
// Single source of truth: this file; add keys here, not to en.ts (the barrel only merges).

export default {
  'nodes.title': 'Node management',
  'nodes.description': 'Manage device nodes: heartbeat, ownership, capability profile and lifecycle status.',
  'nodes.refresh': 'Refresh',
  'nodes.filter.status': 'Filter by status',
  'nodes.total': '{{total}} nodes',
  'nodes.empty': 'No nodes yet',
  'nodes.loadFail': 'Failed to load nodes',

  'nodes.client.description': 'View registered desktop devices, their status, and their latest heartbeat.',
  'nodes.client.openWorkbench': 'Open Workbench',
  'nodes.client.emptyAdmin': 'No desktop devices registered yet',
  'nodes.client.emptyMine': 'Sign in to the desktop app with this account to register your device.',
  'nodes.client.loadFail': 'Could not load desktop devices',
  'nodes.client.fingerprint': 'Last 8 fingerprint characters',
  'nodes.client.ownerId': 'User #{{id}}',
  'nodes.client.ownerUnknown': 'Unassigned',
  'nodes.client.notDispatchable': '{{status}} · Unavailable for dispatch',

  'nodes.status.online': 'Online',
  'nodes.status.offline': 'Offline',
  'nodes.status.orphaned': 'Orphaned',
  'nodes.status.revoked': 'Revoked',
  'nodes.profile.personal': 'Personal',
  'nodes.profile.shared': 'Shared',

  'nodes.col.status': 'Status',
  'nodes.col.deviceFingerprint': 'Device fingerprint',
  'nodes.col.capabilityProfile': 'Capability profile',
  'nodes.col.ownerUserId': 'Owner',
  'nodes.col.lastHeartbeatAt': 'Last heartbeat',
  'nodes.col.clientVersion': 'Client version',
  'nodes.col.executorId': 'Executor ID',
  'nodes.col.actions': 'Actions',

  'nodes.orphan': 'Mark orphaned',
  'nodes.orphanConfirmTitle': 'Mark this node as orphaned?',
  'nodes.orphanConfirmDesc': 'The node immediately stops receiving new tasks; the record is kept and can be revoked afterwards.',
  'nodes.orphanOk': 'Mark orphaned',
  'nodes.orphanCancel': 'Cancel',
  'nodes.orphanDone': 'Node marked as orphaned',
  'nodes.orphanFail': 'Failed to mark node as orphaned',

  'nodes.revoke': 'Revoke',
  'nodes.revokeConfirmTitle': 'Revoke this node?',
  'nodes.revokeConfirmDesc': 'Revocation is irreversible: the device credential is invalidated immediately and re-registration requires admin approval.',
  'nodes.revokeOk': 'Revoke',
  'nodes.revokeCancel': 'Cancel',
  'nodes.revokeDone': 'Node revoked',
  'nodes.revokeFail': 'Failed to revoke node',
};
