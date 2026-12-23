// i18n 分组词条（en）——单元 `a2aCallbacks`。
// A2A outbound callback admin page: deliveries, callback configs, create form, ping test.
// Keep the key set identical to a2aCallbacks.zh.ts.

export default {
  'a2aCallbacks.page.title': 'A2A Outbound Callbacks',
  'a2aCallbacks.page.subtitle':
    'Manage outbound callback subscriptions, signed delivery ledger and manual redelivery for A2A tasks',
  'a2aCallbacks.refresh': 'Refresh',
  'a2aCallbacks.loadFail': 'Failed to load, please try again later',
  'a2aCallbacks.count': '{{count}} items',

  'a2aCallbacks.tab.deliveries': 'Deliveries',
  'a2aCallbacks.tab.configs': 'Callback configs',

  'a2aCallbacks.deliveries.empty': 'No delivery records yet',
  'a2aCallbacks.configs.empty': 'No callback configs yet',

  'a2aCallbacks.col.taskId': 'Task ID',
  'a2aCallbacks.col.event': 'Event',
  'a2aCallbacks.col.status': 'Status',
  'a2aCallbacks.col.attemptCount': 'Attempts',
  'a2aCallbacks.col.lastStatusCode': 'Last status',
  'a2aCallbacks.col.nextAttemptAt': 'Next retry',
  'a2aCallbacks.col.lastError': 'Last error',
  'a2aCallbacks.col.succeededAt': 'Succeeded at',
  'a2aCallbacks.col.actions': 'Actions',
  'a2aCallbacks.col.callbackUrl': 'Callback URL',
  'a2aCallbacks.col.events': 'Subscribed events',
  'a2aCallbacks.col.enabled': 'Enabled',
  'a2aCallbacks.col.source': 'Source',
  'a2aCallbacks.col.createdAt': 'Created at',
  'a2aCallbacks.col.updatedAt': 'Updated at',

  'a2aCallbacks.status.pending': 'Pending',
  'a2aCallbacks.status.delivering': 'Delivering',
  'a2aCallbacks.status.succeeded': 'Succeeded',
  'a2aCallbacks.status.dead': 'Dead',

  'a2aCallbacks.enabled.on': 'On',
  'a2aCallbacks.enabled.off': 'Off',
  'a2aCallbacks.source.apiKey': 'Registered via API Key',
  'a2aCallbacks.source.user': 'Registered from admin UI',

  'a2aCallbacks.redeliver.label': 'Redeliver',
  'a2aCallbacks.redeliver.busy': 'Redelivering',
  'a2aCallbacks.redeliver.confirmTitle': 'Redeliver this record?',
  'a2aCallbacks.redeliver.confirmBody':
    'Reset the record to pending and deliver once immediately.',
  'a2aCallbacks.redeliver.okText': 'Redeliver',
  'a2aCallbacks.redeliver.submitted': 'Redelivery submitted',
  'a2aCallbacks.redeliver.fail': 'Redelivery failed',

  'a2aCallbacks.create.button': 'New callback',
  'a2aCallbacks.test.button': 'Test URL',

  'a2aCallbacks.form.createTitle': 'New callback config',
  'a2aCallbacks.form.testTitle': 'Connectivity test',
  'a2aCallbacks.form.submit': 'Save',
  'a2aCallbacks.form.testSubmit': 'Send test',
  'a2aCallbacks.form.created': 'Callback config created',
  'a2aCallbacks.form.createFail': 'Failed to create callback config',
  'a2aCallbacks.form.secretOnce':
    'The signing secret is returned only this once; store it securely',

  'a2aCallbacks.form.field.taskId': 'Task ID',
  'a2aCallbacks.form.field.taskId.required': 'Task ID is required',
  'a2aCallbacks.form.field.taskId.placeholder': 'A2A task handle ID',
  'a2aCallbacks.form.field.callbackUrl': 'Callback URL',
  'a2aCallbacks.form.field.callbackUrl.required': 'Callback URL is required',
  'a2aCallbacks.form.field.callbackUrl.invalid': 'Enter a valid http/https URL',
  'a2aCallbacks.form.field.secret': 'Signing secret',
  'a2aCallbacks.form.field.secret.hint':
    'Leave blank to generate a random secret; plaintext is returned once at creation',
  'a2aCallbacks.form.field.secret.placeholder':
    'Optional, auto-generated if blank',
  'a2aCallbacks.form.field.events': 'Subscribed events',
  'a2aCallbacks.form.field.enabled': 'Enabled',

  'a2aCallbacks.test.ok': 'Test request succeeded',
  'a2aCallbacks.test.fail': 'Test failed',
  'a2aCallbacks.test.resultTitle': 'Status {{status}} · {{ms}} ms',
  'a2aCallbacks.test.statusCode': 'HTTP status: {{status}}',
  'a2aCallbacks.test.durationMs': 'Duration: {{ms}} ms',
};
