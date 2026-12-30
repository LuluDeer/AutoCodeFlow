// i18n 分组词条（en）——unit `changeLedger`: asset change diff timeline and safe rollback (W4-9).
// Flat dotted keys; the zh file must carry the exact same key set.

export default {
  'changeLedger.title': 'Change Ledger',
  'changeLedger.subtitle':
    'Change timeline for knowledge base articles and system configs: inspect field-level diffs; admins can safely roll back on the whitelist',

  'changeLedger.filter.all': 'All',
  'changeLedger.filter.assetId': 'Asset ID',
  'changeLedger.filter.refresh': 'Refresh',

  'changeLedger.assetType.kb_article': 'KB Article',
  'changeLedger.assetType.system_config': 'System Config',

  'changeLedger.action.create': 'Create',
  'changeLedger.action.update': 'Update',
  'changeLedger.action.rollback': 'Rollback',

  'changeLedger.field.actor': 'Operator: {{id}}',
  'changeLedger.field.reason': 'Reason: {{reason}}',
  'changeLedger.field.diff': 'Field-Level Changes',

  'changeLedger.diff.field': 'Field',
  'changeLedger.diff.type': 'Type',
  'changeLedger.diff.before': 'Before',
  'changeLedger.diff.after': 'After',
  'changeLedger.diff.added': 'Added',
  'changeLedger.diff.removed': 'Removed',
  'changeLedger.diff.changed': 'Changed',
  'changeLedger.diff.empty': 'No field-level changes',

  'changeLedger.badge.rolledBack': 'Rolled Back',
  'changeLedger.badge.rollbackEntry': 'Rollback Event',

  'changeLedger.button.rollback': 'Roll Back This Change',

  'changeLedger.modal.title': 'Roll Back Change',
  'changeLedger.modal.risk':
    'Rolling back restores the asset to the state before this change; credential-like configs are not rollbackable.',
  'changeLedger.modal.targetAssetVersion': 'Will roll back to content version v{{version}} (the content before this change)',
  'changeLedger.modal.targetLedgerVersion': 'Will roll back to ledger version v{{version}} (the state before this change)',
  'changeLedger.modal.reason': 'Rollback reason (optional; no credentials or secrets)',
  'changeLedger.modal.submit': 'Confirm Rollback',
  'changeLedger.modal.cancel': 'Cancel',
  'changeLedger.modal.diverged':
    'The asset has later modifications; rolling back will overwrite them. Submit again to confirm.',
  'changeLedger.modal.divergedConfirm': 'Overwrite and Roll Back',
  'changeLedger.modal.divergedSummary':
    'Ledger entry {{id}} (asset {{assetId}}) has later modifications; the server did not return a current version or diff summary.',
  'changeLedger.modal.divergedUnknown': 'unknown',
  'changeLedger.modal.divergedDetail':
    'Current version {{currentVersion}}, target rollback version {{targetVersion}} (ledger version {{ledgerVersion}}); last change {{updatedAt}}, last rollback {{rolledBackAt}}. Metadata only; no asset body.',
  'changeLedger.modal.reloadLatest': 'Reload Latest',

  'changeLedger.rollback.success': 'Rollback succeeded',

  'changeLedger.empty.list': 'No change records yet',
};
