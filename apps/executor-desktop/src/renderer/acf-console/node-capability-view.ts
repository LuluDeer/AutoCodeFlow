/**
 * C12：本机能力与本地授权状态面板的纯视图模型（无 React / 无 IO）。
 *
 * 数据来源与边界：
 *  - node/mine（node.controller.ts:152）→ NodeResponseDto[]：只取 id / capabilityProfile /
 *    status / lastHeartbeatAt / clientVersion；deviceFingerprint、ownerUserId 等不进入视图。
 *  - 本机 executor 上报的 capabilities（executor-node/src/capabilities.ts:12 与
 *    executor-python/capabilities.py:15 的键名逐字对齐）：只做展示，不写回。
 *  - `local.file.read` 的授权证据不是 node/mine 字段，也不能从 executor capabilities
 *    推断；必须由 loader 明确传入 localFileReadGranted。缺省是 unknown，绝不当作已授权。
 *
 * 所有输入都按不可信数据处理：缺值/非法值一律落 unknown / missing，不伪装成可用。
 * 文案以 i18n key 返回（labelKey / hintKey / reasonKey），组件再按当前 locale 取字。
 */

export type NodeCapabilityTone = 'success' | 'warning' | 'danger' | 'neutral';

export type NodeCapabilityProfileToken = 'personal' | 'shared' | 'unknown';

export type NodeCapabilityStatusToken =
  | 'online'
  | 'offline'
  | 'orphaned'
  | 'revoked'
  | 'unknown';

export type NodeCapabilitySnapshotState = 'ready' | 'empty' | 'missing';

export type LocalFileReadState = 'authorized' | 'not-authorized' | 'unknown' | 'unavailable';

export interface NodeCapabilityProfileView {
  token: NodeCapabilityProfileToken;
  labelKey: string;
  hintKey: string;
}

export interface NodeCapabilityStatusView {
  token: NodeCapabilityStatusToken;
  labelKey: string;
  hintKey: string;
  tone: NodeCapabilityTone;
  /** 仅 online 为 true；unknown 也必须是 false（不能把无数据当作可派发）。 */
  dispatchable: boolean;
}

export interface NodeCapabilityItemView {
  /** React key / 调试用；界面不得直接显示（recognized=false 时为聚合占位）。 */
  key: string;
  labelKey: string;
  recognized: boolean;
  /** 同类未归类能力被折叠为一项时的计数；其它情况为 1。 */
  count: number;
}

export interface LocalFileReadView {
  state: LocalFileReadState;
  labelKey: string;
  /** 未授权/未知/不可用的原因；已授权时为 null。 */
  reasonKey: string | null;
  tone: NodeCapabilityTone;
  /** 只有 state === 'authorized' 才为 true。 */
  authorized: boolean;
}

export interface NodeCapabilityView {
  nodeFound: boolean;
  nodeId: string | null;
  profile: NodeCapabilityProfileView;
  status: NodeCapabilityStatusView;
  lastHeartbeatAt: string | null;
  clientVersion: string | null;
  capabilitySnapshot: NodeCapabilitySnapshotState;
  capabilities: NodeCapabilityItemView[];
  localFileRead: LocalFileReadView;
  /** 节点数据缺失/不匹配时的说明 key；正常匹配时为 null。 */
  noticeKey: string | null;
}

export interface NodeCapabilityViewInput {
  /** GET /api/nodes/mine 的 data（NodeResponseDto[]；也接受 {data: [...]} 包络）。 */
  nodes?: unknown;
  /** 本机 personal-node 状态里的 nodeId，用于选中属于这台电脑的那一行。 */
  nodeId?: string | null;
  /** 本机 executor 最近一次上报的 capabilities 键数组；null/undefined=没有快照。 */
  localCapabilities?: unknown;
  /**
   * local.file.read 授权证据：true=已确认授权，false=已确认未授权，
   * null/undefined=未知。它不是 node/mine 字段，不能从 executor capabilities 推断。
   */
  localFileReadGranted?: boolean | null;
}

/**
 * 本机 executor 能力键 → 人话标签 key。
 *
 * 覆盖 executor-node / executor-python 的全部内置键与 runtime 键，以及 desktop
 * agent-host 上报的能力键。未收录的键会被折叠成一条「其他未归类能力」，绝不
 * 把裸 key 直接渲染给用户。
 */
export const CAPABILITY_LABEL_KEYS: Readonly<Record<string, string>> = {
  execute: 'nodeCapability.capability.execute',
  pull: 'nodeCapability.capability.pull',
  'control:config-reload': 'nodeCapability.capability.controlConfigReload',
  'control:kill': 'nodeCapability.capability.controlKill',
  'control:deploy': 'nodeCapability.capability.controlDeploy',
  'control:app-stop': 'nodeCapability.capability.controlAppStop',
  'control:app-uninstall': 'nodeCapability.capability.controlAppUninstall',
  'control:update-package': 'nodeCapability.capability.controlUpdatePackage',
  'telemetry:deployed-apps': 'nodeCapability.capability.telemetryDeployedApps',
  'telemetry:conflict-v8': 'nodeCapability.capability.telemetryConflictV8',
  'sandbox:bwrap': 'nodeCapability.capability.sandboxBwrap',
  shell: 'nodeCapability.capability.shell',
  node: 'nodeCapability.capability.node',
  python: 'nodeCapability.capability.python',
  filesystem: 'nodeCapability.capability.filesystem',
  http: 'nodeCapability.capability.http',
  browser: 'nodeCapability.capability.browser',
  gui: 'nodeCapability.capability.gui',
  'agent:sop': 'nodeCapability.capability.agentSop',
};

/** 本机能力面板的 zh/en 文案表（键位两侧严格一致，selftest 逐键断言）。 */
export const NODE_CAPABILITY_TEXTS: Record<'zh' | 'en', Record<string, string>> = {
  zh: {
    'nodeCapability.title': '本机能力',
    'nodeCapability.desc': '中台认定的节点形态与状态、本机执行器上报的能力，以及本地文件读取授权（只读）。',
    'nodeCapability.readOnly': '只读',
    'nodeCapability.loading': '正在读取本机能力…',
    'nodeCapability.empty': '暂无本机能力数据，不能确认这台电脑可承接的任务。',
    'nodeCapability.section.node': '中台节点',
    'nodeCapability.section.capabilities': '本机执行器能力',
    'nodeCapability.section.capabilitiesHint': '来自本机执行器最近一次上报；只读。',
    'nodeCapability.section.localFile': '本地文件读取',
    'nodeCapability.label.nodeId': '节点',
    'nodeCapability.label.clientVersion': '客户端版本',
    'nodeCapability.label.profile': '工位形态',
    'nodeCapability.label.status': '节点状态',
    'nodeCapability.profile.personal': '个人专用工位',
    'nodeCapability.profile.personal.hint': '仅归属人本人可用。',
    'nodeCapability.profile.shared': '共享工位',
    'nodeCapability.profile.shared.hint': '可供多名成员使用。',
    'nodeCapability.profile.unknown': '形态未知',
    'nodeCapability.profile.unknown.hint': '未取得或无法识别工位形态，不能据此判断可用范围。',
    'nodeCapability.status.online': '在线',
    'nodeCapability.status.online.hint': '中台可见本机在线，可以接收已授权的任务。',
    'nodeCapability.status.offline': '离线',
    'nodeCapability.status.offline.hint': '心跳超时或已主动下线，当前不接收新任务。',
    'nodeCapability.status.orphaned': '已孤立',
    'nodeCapability.status.orphaned.hint': '原主人已离职或账号停用，中台已停止派发新任务；需管理员处理。',
    'nodeCapability.status.revoked': '已吊销',
    'nodeCapability.status.revoked.hint': '设备凭据已失效且不可恢复；需管理员重新登记。',
    'nodeCapability.status.unknown': '状态未知',
    'nodeCapability.status.unknown.hint': '未取得可识别的中台节点状态，不能视为可用。',
    'nodeCapability.capability.execute': '执行任务',
    'nodeCapability.capability.pull': '拉取任务',
    'nodeCapability.capability.controlConfigReload': '重载配置',
    'nodeCapability.capability.controlKill': '终止进程',
    'nodeCapability.capability.controlDeploy': '部署应用',
    'nodeCapability.capability.controlAppStop': '停止应用',
    'nodeCapability.capability.controlAppUninstall': '卸载应用',
    'nodeCapability.capability.controlUpdatePackage': '更新软件包',
    'nodeCapability.capability.telemetryDeployedApps': '已部署应用遥测',
    'nodeCapability.capability.telemetryConflictV8': '冲突遥测',
    'nodeCapability.capability.sandboxBwrap': '沙箱隔离',
    'nodeCapability.capability.shell': 'Shell 命令',
    'nodeCapability.capability.node': 'Node.js 运行时',
    'nodeCapability.capability.python': 'Python 运行时',
    'nodeCapability.capability.filesystem': '本地文件系统',
    'nodeCapability.capability.http': '网络请求',
    'nodeCapability.capability.browser': '浏览器自动化',
    'nodeCapability.capability.gui': '桌面界面自动化',
    'nodeCapability.capability.agentSop': 'SOP 智能体',
    'nodeCapability.capability.unknown': '其他未归类能力',
    'nodeCapability.capability.unknownHint': '本视图尚未收录这些能力键，不直接展示原始键名。',
    'nodeCapability.capability.empty': '本机执行器尚未上报任何能力。',
    'nodeCapability.capability.missing': '未取得本机能力快照，不能确认这台电脑可承接的任务。',
    'nodeCapability.localFile.authorized': '已授权',
    'nodeCapability.localFile.notAuthorized': '未授权',
    'nodeCapability.localFile.unknown': '授权状态未知',
    'nodeCapability.localFile.unavailable': '当前不可用',
    'nodeCapability.localFile.reason.notGranted': '当前没有本地文件读取授权。',
    'nodeCapability.localFile.reason.noEvidence': '未取得授权证据，不能视为已授权。',
    'nodeCapability.localFile.reason.noNode': '未找到本机节点，无法确认本地文件读取授权。',
    'nodeCapability.localFile.reason.nodeUnknown': '节点状态未知，无法确认本地文件读取是否可用。',
    'nodeCapability.localFile.reason.nodeOffline': '节点离线，本地文件读取当前不可用。',
    'nodeCapability.localFile.reason.nodeOrphaned': '节点已孤立并停止派发，本地文件读取不可用。',
    'nodeCapability.localFile.reason.nodeRevoked': '节点已吊销，本地文件读取不可用。',
    'nodeCapability.localFile.note': '授权只对已授权的员工会话生效，每次读取仍需本机确认。',
    'nodeCapability.notice.nodesMissing': '未取得中台节点数据，无法确认本机节点形态、状态与授权。',
    'nodeCapability.notice.nodesInvalid': '中台节点数据格式无法识别，不能确认本机节点状态。',
    'nodeCapability.notice.nodesEmpty': '中台节点列表中没有这台电脑的记录，可能尚未注册。',
    'nodeCapability.notice.nodeIdMissing': '未提供本机节点 ID，无法确认中台节点列表里哪一条属于这台电脑。',
    'nodeCapability.notice.nodeNotFound': '中台节点列表中没有与这台电脑匹配的节点。',
  },
  en: {
    'nodeCapability.title': 'Local capabilities',
    'nodeCapability.desc': 'Platform-assigned node profile and status, capabilities reported by the local executor, and local file read authorization (read-only).',
    'nodeCapability.readOnly': 'Read-only',
    'nodeCapability.loading': 'Loading local capabilities…',
    'nodeCapability.empty': 'No local capability data yet; this computer\'s supported tasks cannot be confirmed.',
    'nodeCapability.section.node': 'Platform node',
    'nodeCapability.section.capabilities': 'Local executor capabilities',
    'nodeCapability.section.capabilitiesHint': 'From the local executor\'s latest report; read-only.',
    'nodeCapability.section.localFile': 'Local file reading',
    'nodeCapability.label.nodeId': 'Node',
    'nodeCapability.label.clientVersion': 'Client version',
    'nodeCapability.label.profile': 'Workstation profile',
    'nodeCapability.label.status': 'Node status',
    'nodeCapability.profile.personal': 'Personal workstation',
    'nodeCapability.profile.personal.hint': 'Reserved for its owner.',
    'nodeCapability.profile.shared': 'Shared workstation',
    'nodeCapability.profile.shared.hint': 'Available to multiple members.',
    'nodeCapability.profile.unknown': 'Unknown profile',
    'nodeCapability.profile.unknown.hint': 'The workstation profile is missing or unrecognized; do not assume availability.',
    'nodeCapability.status.online': 'Online',
    'nodeCapability.status.online.hint': 'The platform sees this computer online; it can receive authorized tasks.',
    'nodeCapability.status.offline': 'Offline',
    'nodeCapability.status.offline.hint': 'Heartbeat timed out or taken offline; not receiving new tasks.',
    'nodeCapability.status.orphaned': 'Orphaned',
    'nodeCapability.status.orphaned.hint': 'The owner left or the account is disabled; new task dispatch has stopped and an admin must resolve it.',
    'nodeCapability.status.revoked': 'Revoked',
    'nodeCapability.status.revoked.hint': 'Device credentials are revoked and cannot be restored; an admin must re-register it.',
    'nodeCapability.status.unknown': 'Unknown status',
    'nodeCapability.status.unknown.hint': 'No recognizable platform node status; do not assume it is available.',
    'nodeCapability.capability.execute': 'Run tasks',
    'nodeCapability.capability.pull': 'Pull tasks',
    'nodeCapability.capability.controlConfigReload': 'Reload config',
    'nodeCapability.capability.controlKill': 'Kill processes',
    'nodeCapability.capability.controlDeploy': 'Deploy apps',
    'nodeCapability.capability.controlAppStop': 'Stop apps',
    'nodeCapability.capability.controlAppUninstall': 'Uninstall apps',
    'nodeCapability.capability.controlUpdatePackage': 'Update packages',
    'nodeCapability.capability.telemetryDeployedApps': 'Deployed-app telemetry',
    'nodeCapability.capability.telemetryConflictV8': 'Conflict telemetry',
    'nodeCapability.capability.sandboxBwrap': 'Sandbox isolation',
    'nodeCapability.capability.shell': 'Shell commands',
    'nodeCapability.capability.node': 'Node.js runtime',
    'nodeCapability.capability.python': 'Python runtime',
    'nodeCapability.capability.filesystem': 'Local filesystem',
    'nodeCapability.capability.http': 'Network requests',
    'nodeCapability.capability.browser': 'Browser automation',
    'nodeCapability.capability.gui': 'Desktop UI automation',
    'nodeCapability.capability.agentSop': 'SOP agent',
    'nodeCapability.capability.unknown': 'Other unclassified capabilities',
    'nodeCapability.capability.unknownHint': 'Some capability keys are not mapped yet; raw keys are not shown.',
    'nodeCapability.capability.empty': 'The local executor has not reported any capabilities.',
    'nodeCapability.capability.missing': 'No local capability snapshot; this computer\'s supported tasks cannot be confirmed.',
    'nodeCapability.localFile.authorized': 'Authorized',
    'nodeCapability.localFile.notAuthorized': 'Not authorized',
    'nodeCapability.localFile.unknown': 'Authorization unknown',
    'nodeCapability.localFile.unavailable': 'Currently unavailable',
    'nodeCapability.localFile.reason.notGranted': 'This account has no local file read authorization.',
    'nodeCapability.localFile.reason.noEvidence': 'No authorization evidence was provided; do not assume it is authorized.',
    'nodeCapability.localFile.reason.noNode': 'Local node not found; local file read authorization cannot be confirmed.',
    'nodeCapability.localFile.reason.nodeUnknown': 'Node status is unknown; local file read availability cannot be confirmed.',
    'nodeCapability.localFile.reason.nodeOffline': 'Node is offline; local file reading is currently unavailable.',
    'nodeCapability.localFile.reason.nodeOrphaned': 'Node is orphaned and no longer dispatched to; local file reading is unavailable.',
    'nodeCapability.localFile.reason.nodeRevoked': 'Node is revoked; local file reading is unavailable.',
    'nodeCapability.localFile.note': 'Authorization applies only to authorized employee sessions; every read still needs local confirmation.',
    'nodeCapability.notice.nodesMissing': 'No platform node data; the local node profile, status, and authorization cannot be confirmed.',
    'nodeCapability.notice.nodesInvalid': 'The platform node data has an unrecognized shape; node status cannot be confirmed.',
    'nodeCapability.notice.nodesEmpty': 'The platform node list has no record for this computer; it may not be registered yet.',
    'nodeCapability.notice.nodeIdMissing': 'No local node ID was provided, so this computer\'s row cannot be confirmed in the platform node list.',
    'nodeCapability.notice.nodeNotFound': 'No node in the platform node list matches this computer.',
  },
};

/** 按 locale 取本机能力文案；缺键回退 en，再回退 key（与其它 acf-console 文案表同款）。 */
export function createNodeCapabilityTexts(locale: 'zh' | 'en'): (key: string) => string {
  const table = NODE_CAPABILITY_TEXTS[locale] ?? NODE_CAPABILITY_TEXTS.en;
  return (key: string): string => table[key] ?? NODE_CAPABILITY_TEXTS.en[key] ?? key;
}

/** 只用于紧凑展示；完整 id 不进入界面文本。 */
export function shortNodeId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeId(value: unknown): string | null {
  const text = nonEmptyString(value);
  return text === null ? null : text.toLowerCase();
}

/** node/mine 的 data 可以是裸数组，也可以是 {data: [...]} 包络；其它形态一律 null。 */
function readNodeRows(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return null;
}

const STATUS_TONE: Record<NodeCapabilityStatusToken, NodeCapabilityTone> = {
  online: 'success',
  offline: 'danger',
  orphaned: 'danger',
  revoked: 'danger',
  unknown: 'neutral',
};

function profileViewOf(value: unknown): NodeCapabilityProfileView {
  const token: NodeCapabilityProfileToken =
    value === 'personal' || value === 'shared' ? value : 'unknown';
  return {
    token,
    labelKey: `nodeCapability.profile.${token}`,
    hintKey: `nodeCapability.profile.${token}.hint`,
  };
}

function statusViewOf(value: unknown): NodeCapabilityStatusView {
  const token: NodeCapabilityStatusToken =
    value === 'online' || value === 'offline' || value === 'orphaned' || value === 'revoked'
      ? value
      : 'unknown';
  return {
    token,
    labelKey: `nodeCapability.status.${token}`,
    hintKey: `nodeCapability.status.${token}.hint`,
    tone: STATUS_TONE[token],
    dispatchable: token === 'online',
  };
}

interface CapabilityProjection {
  snapshot: NodeCapabilitySnapshotState;
  items: NodeCapabilityItemView[];
}

function capabilityProjection(value: unknown): CapabilityProjection {
  if (!Array.isArray(value)) return { snapshot: 'missing', items: [] };
  if (value.length === 0) return { snapshot: 'empty', items: [] };

  const seen = new Set<string>();
  const items: NodeCapabilityItemView[] = [];
  let unknownCount = 0;

  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const key = raw.trim();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    const labelKey = CAPABILITY_LABEL_KEYS[key];
    if (labelKey) {
      items.push({ key, labelKey, recognized: true, count: 1 });
    } else {
      unknownCount += 1;
    }
  }

  if (items.length === 0 && unknownCount === 0) return { snapshot: 'missing', items: [] };
  if (unknownCount > 0) {
    items.push({
      key: 'unknown',
      labelKey: 'nodeCapability.capability.unknown',
      recognized: false,
      count: unknownCount,
    });
  }
  return { snapshot: 'ready', items };
}

function localFileReadView(
  nodeFound: boolean,
  status: NodeCapabilityStatusToken,
  granted: unknown,
): LocalFileReadView {
  const unknown = (reason: string): LocalFileReadView => ({
    state: 'unknown',
    labelKey: 'nodeCapability.localFile.unknown',
    reasonKey: `nodeCapability.localFile.reason.${reason}`,
    tone: 'neutral',
    authorized: false,
  });
  const unavailable = (reason: string): LocalFileReadView => ({
    state: 'unavailable',
    labelKey: 'nodeCapability.localFile.unavailable',
    reasonKey: `nodeCapability.localFile.reason.${reason}`,
    tone: 'danger',
    authorized: false,
  });

  if (!nodeFound) return unknown('noNode');
  if (status === 'revoked') return unavailable('nodeRevoked');
  if (status === 'orphaned') return unavailable('nodeOrphaned');
  if (status === 'offline') return unavailable('nodeOffline');
  if (status === 'unknown') return unknown('nodeUnknown');
  if (granted === true) {
    return {
      state: 'authorized',
      labelKey: 'nodeCapability.localFile.authorized',
      reasonKey: null,
      tone: 'success',
      authorized: true,
    };
  }
  if (granted === false) {
    return {
      state: 'not-authorized',
      labelKey: 'nodeCapability.localFile.notAuthorized',
      reasonKey: 'nodeCapability.localFile.reason.notGranted',
      tone: 'warning',
      authorized: false,
    };
  }
  return unknown('noEvidence');
}

/**
 * 把 node/mine 响应 + 本机 executor capabilities + local.file.read 授权证据映射为视图。
 *
 * 选行只认显式 nodeId（trim + 大小写不敏感）；不按「列表里只有一条」猜本机，
 * 否则多设备账号会把别人的节点形态误当成自己的。找不到就 nodeFound=false，
 * profile/status 都落 unknown。
 */
export function buildNodeCapabilityView(input: NodeCapabilityViewInput = {}): NodeCapabilityView {
  const rows = readNodeRows(input.nodes);
  const wantedId = normalizeId(input.nodeId);
  let nodeRow: Record<string, unknown> | null = null;
  let noticeKey: string | null = null;

  if (rows === null) {
    noticeKey = input.nodes == null
      ? 'nodeCapability.notice.nodesMissing'
      : 'nodeCapability.notice.nodesInvalid';
  } else if (rows.length === 0) {
    noticeKey = 'nodeCapability.notice.nodesEmpty';
  } else if (wantedId === null) {
    noticeKey = 'nodeCapability.notice.nodeIdMissing';
  } else {
    const matched = rows.find(
      (row): row is Record<string, unknown> =>
        isRecord(row) && normalizeId(row.id) === wantedId,
    );
    if (matched) nodeRow = matched;
    else noticeKey = 'nodeCapability.notice.nodeNotFound';
  }

  const profile = profileViewOf(nodeRow?.capabilityProfile);
  const status = statusViewOf(nodeRow?.status);
  const projection = capabilityProjection(input.localCapabilities);

  return {
    nodeFound: nodeRow !== null,
    nodeId: nodeRow === null ? null : nonEmptyString(nodeRow.id),
    profile,
    status,
    lastHeartbeatAt: nodeRow === null ? null : nonEmptyString(nodeRow.lastHeartbeatAt),
    clientVersion: nodeRow === null ? null : nonEmptyString(nodeRow.clientVersion),
    capabilitySnapshot: projection.snapshot,
    capabilities: projection.items,
    localFileRead: localFileReadView(nodeRow !== null, status.token, input.localFileReadGranted),
    noticeKey,
  };
}
