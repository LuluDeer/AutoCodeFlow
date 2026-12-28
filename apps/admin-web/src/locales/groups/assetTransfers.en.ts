// i18n 分组词条（en）——unit `assetTransfers`：asset transfer for role change / offboarding (W4-4).
// Flat dotted keys; the zh file must carry the exact same key set.

export default {
  'assetTransfers.title': 'Asset Transfer',
  'assetTransfers.subtitle':
    'Transfer business assets to a receiver when someone changes role or leaves: preview first, initiate, wait for receiver confirmation, then ownership transfers by snapshot at confirmation',

  'assetTransfers.tab.pending': 'Pending My Confirmation',
  'assetTransfers.tab.records': 'Transfer Records',

  'assetTransfers.action.create': 'Initiate Transfer',
  'assetTransfers.action.preview': 'Preview Assets',
  'assetTransfers.action.confirm': 'Confirm Receipt',
  'assetTransfers.action.reject': 'Reject',
  'assetTransfers.action.cancel': 'Cancel',
  'assetTransfers.action.refresh': 'Refresh',

  'assetTransfers.field.from': 'Holder',
  'assetTransfers.field.to': 'Receiver',
  'assetTransfers.field.initiator': 'Initiator',
  'assetTransfers.field.reason': 'Reason',
  'assetTransfers.field.status': 'Status',
  'assetTransfers.field.createdAt': 'Initiated At',
  'assetTransfers.field.items': 'Asset Details',
  'assetTransfers.field.result': 'Transferred',

  'assetTransfers.placeholder.from': 'Select holder',
  'assetTransfers.placeholder.to': 'Select receiver',
  'assetTransfers.placeholder.reason': 'Reason for transfer, e.g. role change / offboarding handover',

  'assetTransfers.status.pending_confirmation': 'Pending',
  'assetTransfers.status.confirmed': 'Confirmed',
  'assetTransfers.status.cancelled': 'Cancelled',

  'assetTransfers.preview.empty': 'No transferable business assets',
  'assetTransfers.preview.summary': '{{count}} categories / {{total}} assets',

  'assetTransfers.modal.createTitle': 'Initiate Asset Transfer',
  'assetTransfers.modal.confirmSubmit': 'Initiate Transfer',
  'assetTransfers.modal.cancel': 'Cancel',

  'assetTransfers.confirm.popconfirm':
    'On confirmation the listed assets will be transferred to the receiver. Continue?',
  'assetTransfers.reject.popconfirm':
    'The transfer will be closed and assets keep their current owner. Continue?',
  'assetTransfers.cancel.popconfirm':
    'The transfer will be closed and assets keep their current owner. Continue?',

  'assetTransfers.success.created': 'Transfer initiated, waiting for receiver confirmation',
  'assetTransfers.success.confirmed': 'Receipt confirmed, assets transferred',
  'assetTransfers.success.rejected': 'Transfer rejected',
  'assetTransfers.success.cancelled': 'Transfer cancelled',

  'assetTransfers.item.kind.kb_doc': 'Knowledge Base Doc',
  'assetTransfers.item.kind.event_subscription': 'Event Subscription',
  'assetTransfers.item.kind.task_template': 'Task Template',
  'assetTransfers.item.kind.sop': 'SOP',

  'assetTransfers.column.count': 'Count',
  'assetTransfers.result.affected': '{{affected}} transferred',

  'assetTransfers.empty.records': 'No transfer records',
  'assetTransfers.empty.pending': 'No transfers pending your confirmation',
  'assetTransfers.user.unknown': 'Unknown user',
};
