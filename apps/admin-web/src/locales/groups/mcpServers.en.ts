// i18n group (en) — unit `mcpServers`: inbound MCP server admin surface (register
// external team MCP servers, diagnose connections, cache tool lists, manual invoke).
//
// Status values are closed enums on the backend; the frontend only maps them for display.

export default {
  'mcpServers.title': 'MCP Servers',
  'mcpServers.subtitle':
    'Register external team MCP servers (Streamable HTTP), test connections, refresh tool lists and invoke tools manually; Agents reach these external tools through bridge tools',
  'mcpServers.create': 'Register server',
  'mcpServers.loadFail': 'Failed to load MCP server list',
  'mcpServers.metaHint':
    'ADMIN only; Bearer Token is stored encrypted and never echoed back',

  'mcpServers.colName': 'Name / Endpoint',
  'mcpServers.colEnabled': 'Enabled',
  'mcpServers.colStatus': 'Connection',
  'mcpServers.colToolCount': 'Tools',
  'mcpServers.colLastConnected': 'Last connected',
  'mcpServers.colToken': 'Credential',
  'mcpServers.colActions': 'Actions',

  'mcpServers.statusDisconnected': 'Disconnected',
  'mcpServers.statusConnecting': 'Connecting',
  'mcpServers.statusConnected': 'Connected',
  'mcpServers.statusError': 'Error',
  'mcpServers.lastErrorTag': 'Failure',
  'mcpServers.hasToken': 'Token set',

  'mcpServers.actionConnect': 'Test & refresh tools',
  'mcpServers.actionTools': 'Tool details',
  'mcpServers.actionInvoke': 'Invoke',
  'mcpServers.actionEdit': 'Edit',

  'mcpServers.deleteConfirm':
    'Delete this MCP server? Its stored credential will be cleaned up as well.',
  'mcpServers.deleteSuccess': 'Deleted',
  'mcpServers.deleteFail': 'Delete failed',
  'mcpServers.enabledUpdated': 'Enabled state updated',
  'mcpServers.enabledUpdateFail': 'Failed to update enabled state',
  'mcpServers.connectSuccess': 'Connected: {{count}} tools fetched',
  'mcpServers.connectFail': 'Connection failed',

  'mcpServers.createTitle': 'Register MCP server',
  'mcpServers.editTitle': 'Edit MCP server',
  'mcpServers.save': 'Save',
  'mcpServers.fieldName': 'Name',
  'mcpServers.fieldRequired': 'Required',
  'mcpServers.fieldTooLong': 'Length exceeds limit',
  'mcpServers.namePlaceholder': 'e.g. jira, internal knowledge base',
  'mcpServers.fieldUrl': 'Streamable HTTP endpoint',
  'mcpServers.urlProtocolHint': 'Only http:// or https:// are supported',
  'mcpServers.fieldToken': 'Bearer Token',
  'mcpServers.tokenKeepHint': 'Leave empty to keep the existing token',
  'mcpServers.tokenPlaceholderEdit': 'Leave unchanged',
  'mcpServers.tokenPlaceholderCreate': 'Optional; stored encrypted',
  'mcpServers.fieldEnabled': 'Enabled',
  'mcpServers.fieldAllowPrivate': 'Allow private / loopback targets',
  'mcpServers.privateRiskTitle': 'Private network risk',
  'mcpServers.privateRiskDesc':
    'When enabled, intranet and local addresses are reachable; the cloud metadata range (169.254.0.0/16) is always denied. Enable only when a local MCP server is required.',
  'mcpServers.createSuccess': 'MCP server registered',
  'mcpServers.updateSuccess': 'Changes saved',
  'mcpServers.saveFail': 'Save failed',

  'mcpServers.toolsTitle': 'Tools · {{name}}',
  'mcpServers.toolsEmpty':
    'No tools fetched yet; run "Test & refresh tools" first',
  'mcpServers.schemaNoProps': 'This tool has no explicit parameters',
  'mcpServers.colPropName': 'Parameter',
  'mcpServers.colPropType': 'Type',
  'mcpServers.colPropRequired': 'Required',
  'mcpServers.colPropDesc': 'Description',

  'mcpServers.invokeTitle': 'Invoke · {{name}}',
  'mcpServers.toolSelectPlaceholder': 'Select a tool to call',
  'mcpServers.argsObjectHint':
    'Arguments must be a JSON object (not an array or null)',
  'mcpServers.argsJsonInvalid': 'Arguments are not valid JSON',
  'mcpServers.invokeFail': 'Invoke failed',
  'mcpServers.invokeOk': 'Remote returned OK',
  'mcpServers.invokeIsError': 'Remote returned error',
  'mcpServers.invokeTruncated': 'Result truncated',
  'mcpServers.invokeRun': 'Call',
};
