/**
 * C11（Wave 26）：「我的设备」多设备只读视图的纯视图模型（无 React / 无 IO）。
 *
 * ## 数据来源与边界
 *
 * - `GET /api/nodes/mine`（`node.controller.ts` 的 `listMine`，返回本人全部节点
 *   **含历史状态**）→ `NodeResponseDto[]`：每行只取 `id` / `status` /
 *   `capabilityProfile` / `lastHeartbeatAt`，其余字段（`deviceFingerprint` /
 *   `ownerUserId` / `resourceLimits` / `machineTokenHash`）**不进入视图**，组件也
 *   不渲染指纹（与 C12 的 NodeCapabilityCard 口径一致）。
 * - 本机标识来自 `personalNode.getStatus()`，跨桥只露 `nodeId` **前 8 位**；因此
 *   本机判定只做「前缀唯一匹配」：0 命中 / 多命中一律**不标本机**，绝不猜首行。
 * - 能力：`node/mine` 不回传能力清单（`NodeResponseDto` 无此列），所以能力有两条
 *   来源：① 节点行自身带了 `capabilities`（或 `resourceLimits.capabilities`）→ 直接
 *   用（保持原行为）；② 否则按 `node.executorId` join `GET /api/executors/mine` 的
 *   同 id 行（`ExecutorMineResponseDto` 继承 `ExecutorResponseDto`，带
 *   `capabilities: string[] | null`）。两条都没有才落 `missing`（“无数据”），
 *   **不表示「0 项能力」**；取到的是谁记在 `capabilitiesSource`。未收录的键折叠为
 *   「其他未归类能力」并保留原始键供排障。
 * - 解释器池 / 死信计数：同样来自 `ExecutorResponseDto`（`interpreters`、
 *   `deadLetterCount`），**只**能从 `node.executorId` join 到的执行器行取 ——
 *   `NodeResponseDto` 没有这两列。
 *   - `interpreters` 三态：缺键 / `null` = **未上报**（**不得显示「空池」**，
 *     「不知道」与「池是空的」是两件事）、`[]` = 明确上报为空池、非空 = 版本清单
 *     （`available: false` 的项显式标出，不折叠掉）。
 *   - `deadLetterCount`：`0` = 已上报且没有未送达结果、`>0` = 本机有 N 条结果
 *     没送达、缺键 / `null` / 非法 = 未上报（**不写成 0**）。
 * - 状态 token 与 `node/mine.status` 逐字对齐（`online/offline/orphaned/revoked`），
 *   缺失或非法一律 `unknown`；**只有 `online` 允许呈现为在线**——历史行
 *   （已吊销/已孤立）与离线行不得被渲染成在线。
 *
 * 所有输入按不可信数据处理：坏行丢弃、`null`/坏形状返回 `null`（调用方据此显示
 * 「不可用」而不是「0 台设备」），空数组返回空态视图。文案以 i18n key 返回，
 * 组件用 `createMyDevicesTexts()` 取字；同文件另给一份按 locale 解析好的
 * `label` / `profileLabel` / `lastHeartbeatLabel` 直出字段（便于非 i18n 消费方）。
 */
import { CAPABILITY_LABEL_KEYS, NODE_CAPABILITY_TEXTS, shortNodeId } from './node-capability-view';

export type MyDevicesLocale = 'zh' | 'en';

export type MyDevicesStatusToken = 'online' | 'offline' | 'orphaned' | 'revoked' | 'unknown';

/** 与 `NodeCapabilityTone` 同集合（两张卡的状态色必须同义，避免同一节点换个颜色）。 */
export type MyDevicesTone = 'success' | 'warning' | 'danger' | 'neutral';

/** 某台设备的能力清单可信度：ready=拿到并能映射；empty=明确上报为空；missing=没有数据。 */
export type MyDevicesCapabilitySnapshot = 'ready' | 'empty' | 'missing';

/**
 * 能力清单的来源：node=节点行自带（含 `resourceLimits.capabilities`）；
 * executor=按 `node.executorId` 从 executors/mine join 到的行；none=两处都没有
 * （此时 snapshot 必为 missing）。只用于排障与测试，不改变 snapshot 的语义。
 */
export type MyDevicesCapabilitySource = 'node' | 'executor' | 'none';

export type MyDevicesProfileToken = 'personal' | 'shared' | 'unknown';

/** 视图整体状态：ready=至少一行；empty=本人名下没有设备（明确为空，不是读取失败）。 */
export type MyDevicesState = 'ready' | 'empty';

export interface MyDevicesStatusView {
  token: MyDevicesStatusToken;
  labelKey: string;
  hintKey: string;
  tone: MyDevicesTone;
  /** 唯一真值：只有 `token === 'online'` 为 true。离线/孤立/吊销/未知一律 false。 */
  online: boolean;
}

export interface MyDevicesCapabilityItem {
  /** 原始能力键（排障用；折叠项为固定占位 `unknown`）。 */
  key: string;
  labelKey: string;
  /** 是否命中人话映射表；false = 折叠项。 */
  recognized: boolean;
  /** 折叠项的键数；单键为 1。 */
  count: number;
}

export interface MyDevicesCapabilityView {
  snapshot: MyDevicesCapabilitySnapshot;
  /** 已人话化的能力项（折叠项排在最后）。 */
  known: MyDevicesCapabilityItem[];
  /** 未命中映射表的键数量（已折叠进 known 的最后一项）。 */
  unknownCount: number;
  /** 全部原始键（去重、已 trim），供排障直接展示；missing 时为空。 */
  rawKeys: string[];
}

/**
 * 解释器池可信度：list=拿到版本清单；empty=**明确上报**为空池；missing=没有数据。
 *
 * 与 `MyDevicesCapabilitySnapshot` 同款三态，只是「拿到了」在这里叫 `list`
 * （这一列展示的就是清单本身）。**missing 绝不渲染成「空池」**。
 */
export type MyDevicesInterpreterSnapshot = 'missing' | 'empty' | 'list';

export interface MyDevicesInterpreterItem {
  /** 版本号（trim 后原样，如 `3.12.4`）。 */
  version: string;
  /** 解释器根路径；未上报为 null（不编造）。 */
  path: string | null;
  /**
   * `false` = 已上报但**不可用**（组件必须显式标出）；`true` / `null` = 可用或
   * 未表态 —— 缺键不得读成「不可用」（与 admin-web 的 `available !== false` 同口径）。
   */
  available: boolean | null;
}

export interface MyDevicesInterpreterView {
  snapshot: MyDevicesInterpreterSnapshot;
  /** 去重后的清单（version+path 相同视为同一条）；missing/empty 时为空。 */
  items: MyDevicesInterpreterItem[];
  /** = items.length（missing/empty 为 0，不另作含义）。 */
  total: number;
  /** 显式 `available: false` 的条数。 */
  unavailableCount: number;
  /** 上报了但无法识别而被丢弃的条数（排障用，不参与「空池」判定）。 */
  droppedCount: number;
}

/** 死信计数可信度：pending=有未送达；zero=已上报且没有；missing=没有数据。 */
export type MyDevicesDeadLetterSnapshot = 'missing' | 'zero' | 'pending';

export interface MyDevicesDeadLetterView {
  snapshot: MyDevicesDeadLetterSnapshot;
  /** 仅 zero/pending 为数字；**missing 恒 null**（不写 0，避免伪造「都送到了」）。 */
  count: number | null;
}

export interface MyDeviceRowView {
  /** 中台节点 id（uuid，原样大小写）。 */
  id: string;
  /** 展示用短 id（复用 node-capability-view 的 shortNodeId）。 */
  shortId: string;
  /** 解析后的展示短语（`myDevices.label.local` / `myDevices.label.other`）。 */
  label: string;
  labelKey: string;
  /** 是否本机：本机标识前缀**唯一**命中这一行才为 true。 */
  isLocal: boolean;
  status: MyDevicesStatusView;
  capabilities: MyDevicesCapabilityView;
  /** 这份能力清单从哪来（node / executor / none），见 `MyDevicesCapabilitySource`。 */
  capabilitiesSource: MyDevicesCapabilitySource;
  /** 上报的能力键总数；`null` = 没有数据（不写成 0，避免误报「没有能力」）。 */
  capabilityCount: number | null;
  /** 解释器池三态（missing / empty / list），见 `MyDevicesInterpreterView`。 */
  interpreters: MyDevicesInterpreterView;
  /** 死信计数三态（missing / zero / pending），见 `MyDevicesDeadLetterView`。 */
  deadLetters: MyDevicesDeadLetterView;
  /** 中台原始心跳值（trim 后原样；null = 从未上报）。 */
  lastHeartbeatAt: string | null;
  /** 相对时间短语的 i18n key（never / unknown / justNow / minutes / hours / days / absolute）。 */
  lastHeartbeatKey: string;
  /** 相对时间数值（分钟/小时/天）；justNow/never/unknown/absolute 为 null。 */
  lastHeartbeatCount: number | null;
  /** 解析后的最近心跳短语（absolute 情形给 `YYYY-MM-DD`）。 */
  lastHeartbeatLabel: string;
  profileToken: MyDevicesProfileToken;
  profileLabelKey: string;
  profileLabel: string;
}

export interface MyDevicesView {
  state: MyDevicesState;
  /** 在线优先 → 本机其次 → id 升序（确定性排序，无 locale 影响）。 */
  devices: MyDeviceRowView[];
  total: number;
  onlineCount: number;
  /** 历史状态（orphaned/revoked）的设备数；>0 时组件要提示「不代表当前可用」。 */
  historicalCount: number;
  /** 前缀唯一命中时的本机完整 id；未命中/歧义为 null。 */
  localDeviceId: string | null;
  /** 传入的本机标识（小写规范化后）；未传入/空串为 null。 */
  localNodePrefix: string | null;
  /** 本机标识缺失/过短/未命中/歧义，或列表含历史状态的说明 key；正常为 null。 */
  noticeKey: string | null;
  /** `now` 归一后的 ISO 时间（相对心跳标签的基准，便于测试与排障）。 */
  generatedAt: string;
  locale: MyDevicesLocale;
}

export interface MyDevicesViewInput {
  /** GET /api/nodes/mine 的 data（`NodeResponseDto[]`；也接受 `{data: [...]}` 包络）。 */
  nodes?: unknown;
  /**
   * GET /api/executors/mine 的 data（`ExecutorMineResponseDto[]`；也接受
   * `{data: [...]}` 包络）。按 `node.executorId` join 出能力清单、解释器池与死信计数；缺省或
   * 坏形状 = 没有这份旁路数据（三列都落 `missing`），不猜 id、不造键、不写 0。
   */
  executors?: unknown;
  /** 本机 personal-node 状态的前 8 位前缀（也接受完整 id：一律按前缀匹配）。 */
  localNodeId?: string | null;
  /** 相对心跳的基准时刻；缺省/非法用当前时间（测试可固定）。 */
  now?: Date | number | string | null;
  /** 解析 `label` 等直出字段的语言；缺省 zh（i18n 消费方请用 labelKey）。 */
  locale?: MyDevicesLocale;
}

/** 本机标识可用的最小长度（personalNode 跨桥只露前 8 位）。 */
export const MIN_LOCAL_PREFIX_CHARS = 8;

/**
 * 行内解释器清单的上限（池快照本身可达上万条）：超出部分计入 `droppedCount`，
 * 不让一张只读卡片因为一个巨大的池把渲染拖住。它不是池的截断判据。
 */
export const MAX_INTERPRETER_ITEMS = 200;

export const MY_DEVICES_STATUS_TONE: Readonly<Record<MyDevicesStatusToken, MyDevicesTone>> = {
  online: 'success',
  offline: 'danger',
  orphaned: 'danger',
  revoked: 'danger',
  unknown: 'neutral',
};

export const MY_DEVICES_TEXTS: Record<MyDevicesLocale, Record<string, string>> = {
  zh: {
    'myDevices.title': '我的设备',
    'myDevices.desc': '本账号名下全部个人节点（含已吊销/已孤立的历史行）。只读展示，不提供远程控制、解绑或吊销。',
    'myDevices.readOnly': '只读',
    'myDevices.loading': '正在读取设备列表…',
    'myDevices.empty': '暂无已登记的个人节点。在这台电脑登录并完成本机节点注册后，这里会出现第一条。',
    'myDevices.unavailable': '当前运行环境没有提供「我的设备」只读通道（acfConsole.listMyNodes 不可用），无法读取设备列表。',
    'myDevices.malformed': '中台返回的设备列表格式无法识别，已停止渲染以免把坏数据显示成在线。',
    'myDevices.retry': '重新读取',
    'myDevices.retryHint': '重新读取只刷新列表，不改动任何设备状态。',
    'myDevices.summary': '共 {0} 台设备，在线 {1} 台',
    'myDevices.label.local': '这台电脑',
    'myDevices.label.other': '其他设备',
    'myDevices.local.badge': '本机',
    'myDevices.col.device': '设备',
    'myDevices.col.status': '状态',
    'myDevices.col.capabilities': '能力',
    'myDevices.col.interpreters': '解释器',
    'myDevices.col.deadLetter': '死信',
    'myDevices.col.heartbeat': '最近心跳',
    'myDevices.capability.count': '{0} 项能力',
    'myDevices.capability.empty': '未上报任何能力',
    'myDevices.capability.missing': '中台未回传能力清单',
    'myDevices.capability.rawLabel': '原始键',
    'myDevices.capability.rawHint': '原始能力键仅用于排障，界面主展示用中文说明。',
    'myDevices.interpreters.count': '{0} 个版本',
    'myDevices.interpreters.countWithUnavailable': '{0} 个版本（{1} 个不可用）',
    'myDevices.interpreters.empty': '已上报：池内没有解释器',
    'myDevices.interpreters.missing': '中台未回传解释器池',
    'myDevices.interpreters.unavailable': '不可用',
    'myDevices.interpreters.unavailableHint': '这个版本已上报但当前不可用（执行器探测标记 available:false）。',
    'myDevices.interpreters.pathUnknown': '路径未上报',
    'myDevices.interpreters.more': '还有 {0} 个',
    'myDevices.interpreters.dropped': '已忽略 {0} 条无法识别的上报（不代表池为空）',
    'myDevices.deadLetter.pendingLocal': '本机有 {0} 条结果未送达',
    'myDevices.deadLetter.pending': '该设备有 {0} 条结果未送达',
    'myDevices.deadLetter.zero': '无未送达结果',
    'myDevices.deadLetter.missing': '中台未回传死信计数',
    'myDevices.deadLetter.hint': '执行器会自动对账，无需操作。',
    'myDevices.heartbeat.never': '从未上报',
    'myDevices.heartbeat.unknown': '心跳时间无法解析',
    'myDevices.heartbeat.justNow': '刚刚',
    'myDevices.heartbeat.minutes': '{0} 分钟前',
    'myDevices.heartbeat.hours': '{0} 小时前',
    'myDevices.heartbeat.days': '{0} 天前',
    'myDevices.heartbeat.absolute': '{0}',
    'myDevices.notice.historical': '列表含已吊销/已孤立的设备（历史状态），它们不再接收新任务。',
    'myDevices.notice.localMissing': '未取得本机节点标识，无法判断哪一行是这台电脑。',
    'myDevices.notice.localAmbiguous': '本机节点标识与多台设备前缀相同，未标记「本机」（不猜首行）。',
    'myDevices.notice.localUnmatched': '本机节点标识在本账号的设备里没有匹配行（可能已吊销或换了账号）。',
    'myDevices.notice.prefixTooShort': '本机节点标识过短（需 ≥8 位），未用于匹配。',
  },
  en: {
    'myDevices.title': 'My devices',
    'myDevices.desc': 'Every personal node owned by this account, including historical (revoked/orphaned) rows. Read-only: no remote control, unbind or revoke.',
    'myDevices.readOnly': 'Read-only',
    'myDevices.loading': 'Loading devices…',
    'myDevices.empty': 'No personal node registered yet. Sign in on this machine and register the local node to see the first device here.',
    'myDevices.unavailable': 'This build exposes no read-only "My devices" channel (acfConsole.listMyNodes is unavailable), so the device list cannot be read.',
    'myDevices.malformed': 'The platform returned an unrecognizable device list; rendering stopped instead of showing malformed data as online.',
    'myDevices.retry': 'Reload',
    'myDevices.retryHint': 'Reloading only refreshes the list; it changes no device state.',
    'myDevices.summary': '{0} device(s), {1} online',
    'myDevices.label.local': 'This computer',
    'myDevices.label.other': 'Other device',
    'myDevices.local.badge': 'Local',
    'myDevices.col.device': 'Device',
    'myDevices.col.status': 'Status',
    'myDevices.col.capabilities': 'Capabilities',
    'myDevices.col.interpreters': 'Interpreters',
    'myDevices.col.deadLetter': 'Dead letters',
    'myDevices.col.heartbeat': 'Last heartbeat',
    'myDevices.capability.count': '{0} capability(ies)',
    'myDevices.capability.empty': 'No capability reported',
    'myDevices.capability.missing': 'The platform returned no capability list',
    'myDevices.capability.rawLabel': 'Raw keys',
    'myDevices.capability.rawHint': 'Raw capability keys are for troubleshooting only; the primary label is translated.',
    'myDevices.interpreters.count': '{0} version(s)',
    'myDevices.interpreters.countWithUnavailable': '{0} version(s) ({1} unavailable)',
    'myDevices.interpreters.empty': 'Reported: the pool has no interpreter',
    'myDevices.interpreters.missing': 'The platform returned no interpreter pool',
    'myDevices.interpreters.unavailable': 'unavailable',
    'myDevices.interpreters.unavailableHint': 'This version is reported but currently unavailable (the executor probe set available:false).',
    'myDevices.interpreters.pathUnknown': 'path not reported',
    'myDevices.interpreters.more': 'and {0} more',
    'myDevices.interpreters.dropped': 'Ignored {0} unrecognizable entr(ies); that does not mean the pool is empty',
    'myDevices.deadLetter.pendingLocal': '{0} result(s) from this machine not delivered',
    'myDevices.deadLetter.pending': '{0} result(s) from this device not delivered',
    'myDevices.deadLetter.zero': 'No undelivered results',
    'myDevices.deadLetter.missing': 'The platform returned no dead-letter count',
    'myDevices.deadLetter.hint': 'The executor reconciles automatically; no action needed.',
    'myDevices.heartbeat.never': 'Never reported',
    'myDevices.heartbeat.unknown': 'Heartbeat time is unparseable',
    'myDevices.heartbeat.justNow': 'Just now',
    'myDevices.heartbeat.minutes': '{0} min ago',
    'myDevices.heartbeat.hours': '{0} h ago',
    'myDevices.heartbeat.days': '{0} d ago',
    'myDevices.heartbeat.absolute': '{0}',
    'myDevices.notice.historical': 'The list contains revoked/orphaned devices (historical rows); they no longer receive new tasks.',
    'myDevices.notice.localMissing': 'No local node id was available, so no row can be marked as this computer.',
    'myDevices.notice.localAmbiguous': 'The local node id matches several devices by prefix; nothing is marked as local (no first-row guessing).',
    'myDevices.notice.localUnmatched': 'The local node id matches no device of this account (maybe revoked, or a different account).',
    'myDevices.notice.prefixTooShort': 'The local node id is too short (needs ≥8 chars); it was not used for matching.',
  },
};

/**
 * 取字器：先查本模块的词条表，再回落到 `node-capability-view` 的
 * `NODE_CAPABILITY_TEXTS`（状态/工位/能力的人话文案在那里，复用而不是抄第二份）。
 * 额外参数按 `{0}` / `{1}` 顺序插值。
 */
export function createMyDevicesTexts(
  locale: MyDevicesLocale,
): (key: string, ...values: Array<string | number>) => string {
  const own = MY_DEVICES_TEXTS[locale] ?? MY_DEVICES_TEXTS.zh;
  const fallback = NODE_CAPABILITY_TEXTS[locale] ?? NODE_CAPABILITY_TEXTS.zh;
  return (key, ...values) => {
    const template = own[key] ?? fallback[key] ?? key;
    return values.reduce<string>(
      (text, value, index) => text.split(`{${index}}`).join(String(value)),
      template,
    );
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** node/mine 的 data 可以是裸数组，也可以是 {data: [...]} 包络；其它形态一律 null。 */
function readDeviceRows(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.data)) return value.data;
  return null;
}

function normalizeNowMs(value: unknown): number {
  let ms = Number.NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') {
    const t = value.trim();
    if (t !== '') ms = Date.parse(t);
  }
  return Number.isFinite(ms) ? ms : Date.now();
}

function normalizeLocalInput(value: unknown): { raw: string | null; usable: boolean } {
  if (typeof value !== 'string') return { raw: null, usable: false };
  const trimmed = value.trim().toLowerCase();
  if (trimmed === '') return { raw: null, usable: false };
  return { raw: trimmed, usable: trimmed.length >= MIN_LOCAL_PREFIX_CHARS };
}

function statusViewOf(value: unknown): MyDevicesStatusView {
  const token: MyDevicesStatusToken =
    value === 'online' || value === 'offline' || value === 'orphaned' || value === 'revoked'
      ? value
      : 'unknown';
  return {
    token,
    labelKey: `nodeCapability.status.${token}`,
    hintKey: `nodeCapability.status.${token}.hint`,
    tone: MY_DEVICES_STATUS_TONE[token],
    online: token === 'online',
  };
}

function profileViewOf(value: unknown): { token: MyDevicesProfileToken; labelKey: string } {
  const token: MyDevicesProfileToken =
    value === 'personal' || value === 'shared' ? value : 'unknown';
  return { token, labelKey: `nodeCapability.profile.${token}` };
}

/** 行内能力键：优先 `capabilities`，兼容 `resourceLimits.capabilities`；都没有 = 无数据。 */
function readCapabilityRaw(row: Record<string, unknown>): unknown {
  if (row.capabilities !== undefined) return row.capabilities;
  const limits = row.resourceLimits;
  if (isRecord(limits) && limits.capabilities !== undefined) return limits.capabilities;
  return undefined;
}

/**
 * executors/mine → `executorId(小写) → 整行`。
 *
 * 索引**整行**而不只是能力数组：能力、解释器池、死信计数是同一行上的三件事，
 * 各走各的 Map 会让「这一行到底在不在」出现两个真相。
 *
 * 只收「id 非空」的行（同 id 只认首行，与后端 createdAt DESC 的首行一致）：
 * 某列本身是不是数组由各列的读取函数判定——空数组要留着（那是**明确上报为空**，
 * 与「没有这份数据」不是一回事），非数组/null 当作没回传，绝不伪造空清单。
 * 形状与 node/mine 一致：裸数组或 `{data: [...]}` 包络，其它一律空索引。
 */
function executorRowIndexOf(value: unknown): Map<string, Record<string, unknown>> {
  const index = new Map<string, Record<string, unknown>>();
  const rows = readDeviceRows(value);
  if (rows === null) return index;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = nonEmptyString(row.id);
    if (id === null) continue;
    const key = id.toLowerCase();
    if (index.has(key)) continue;
    index.set(key, row);
  }
  return index;
}

/** 按 `node.executorId`（trim + 大小写不敏感）取 executors/mine 的同一行；没有引用/未命中为 null。 */
function resolveExecutorRow(
  row: Record<string, unknown>,
  executors: Map<string, Record<string, unknown>>,
): Record<string, unknown> | null {
  const executorId = nonEmptyString(row.executorId);
  if (executorId === null) return null;
  return executors.get(executorId.toLowerCase()) ?? null;
}

/**
 * 一行设备的能力来源与原始数组：节点行自带的数组优先（兼容旧行为，含「明确为空」的
 * `[]`），其次取 join 到的执行器行的 `capabilities`。
 * 非数组一律不算数据，落到 none（snapshot 由 `capabilityViewOf` 判成 missing）——
 * 「join 到了行但该列没回传」不得报成来源 executor，否则读面会把「没数据」说成
 * 「有数据」。
 */
function resolveCapabilityRaw(
  row: Record<string, unknown>,
  executorRow: Record<string, unknown> | null,
): { raw: unknown; source: MyDevicesCapabilitySource } {
  const own = readCapabilityRaw(row);
  if (Array.isArray(own)) return { raw: own, source: 'node' };
  if (executorRow !== null && Array.isArray(executorRow.capabilities)) {
    return { raw: executorRow.capabilities, source: 'executor' };
  }
  return { raw: own, source: 'none' };
}

/**
 * 执行器行的解释器池 → 三态视图。
 *
 * - 没有 join 到行 / 该列缺键 / `null` / 不是数组 → `missing`（**不是空池**）；
 * - `[]` → `empty`（执行器明确说了「池是空的」，旧版执行器不会发这个键）；
 * - 非空 → `list`，逐项归一：非对象 / 版本号缺失或空串的条目丢弃并计入
 *   `droppedCount`（不猜版本、不把坏条目伪装成一条可用解释器）；version+path
 *   相同的重复项只留首条。全部条目都无法识别时落 `missing`——「有数据但读不懂」
 *   与「读到了空池」不是一回事。
 * - `available` 只认真正的布尔值：`false` = 不可用（组件显式标出），其它一律
 *   `null`（未表态，不得读成不可用）。
 */
function interpreterViewOf(executorRow: Record<string, unknown> | null): MyDevicesInterpreterView {
  const missing: MyDevicesInterpreterView = {
    snapshot: 'missing',
    items: [],
    total: 0,
    unavailableCount: 0,
    droppedCount: 0,
  };
  const raw = executorRow?.interpreters;
  if (!Array.isArray(raw)) return missing;
  if (raw.length === 0) return { ...missing, snapshot: 'empty' };

  const seen = new Set<string>();
  const items: MyDevicesInterpreterItem[] = [];
  let droppedCount = 0;
  for (const entry of raw) {
    if (items.length >= MAX_INTERPRETER_ITEMS) {
      droppedCount += 1;
      continue;
    }
    if (!isRecord(entry)) {
      droppedCount += 1;
      continue;
    }
    const version = nonEmptyString(entry.version);
    if (version === null) {
      droppedCount += 1;
      continue;
    }
    const path = nonEmptyString(entry.path);
    const key = `${version}\u0000${path ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      version,
      path,
      available: typeof entry.available === 'boolean' ? entry.available : null,
    });
  }
  if (items.length === 0) return { ...missing, droppedCount };
  return {
    snapshot: 'list',
    items,
    total: items.length,
    unavailableCount: items.filter((item) => item.available === false).length,
    droppedCount,
  };
}

/**
 * 执行器行的死信计数 → 三态视图。
 *
 * `0` = 已上报且没有未送达结果；`>0` = pending；缺键 / `null` / 非数字 / 负数 /
 * 非有限值 = `missing`。**missing 不写 0**：把「中台没说」呈现成「都送到了」正是
 * 这一列要修掉的那种谎报。小数按向下取整（列是 int，防御坏上报）。
 */
function deadLetterViewOf(executorRow: Record<string, unknown> | null): MyDevicesDeadLetterView {
  const raw = executorRow?.deadLetterCount;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return { snapshot: 'missing', count: null };
  }
  const count = Math.floor(raw);
  return count === 0
    ? { snapshot: 'zero', count: 0 }
    : { snapshot: 'pending', count };
}

function capabilityViewOf(raw: unknown): MyDevicesCapabilityView {
  const missing: MyDevicesCapabilityView = {
    snapshot: 'missing',
    known: [],
    unknownCount: 0,
    rawKeys: [],
  };
  if (!Array.isArray(raw)) return missing;
  if (raw.length === 0) return { ...missing, snapshot: 'empty' };

  const seen = new Set<string>();
  const rawKeys: string[] = [];
  for (const entry of raw) {
    const key = nonEmptyString(entry);
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    rawKeys.push(key);
  }
  if (rawKeys.length === 0) return missing;

  const known: MyDevicesCapabilityItem[] = [];
  let unknownCount = 0;
  for (const key of rawKeys) {
    const labelKey = CAPABILITY_LABEL_KEYS[key];
    if (labelKey) known.push({ key, labelKey, recognized: true, count: 1 });
    else unknownCount += 1;
  }
  if (unknownCount > 0) {
    known.push({
      key: 'unknown',
      labelKey: 'nodeCapability.capability.unknown',
      recognized: false,
      count: unknownCount,
    });
  }
  return { snapshot: 'ready', known, unknownCount, rawKeys };
}

interface HeartbeatView {
  at: string | null;
  key: string;
  count: number | null;
  /** 解析成功时的毫秒值；`absolute` 分支用它算天数兜底，避免再解析一次。 */
  ms: number | null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const ABSOLUTE_AFTER_DAYS = 7;

/**
 * 最近心跳：`online` 判定只看 `status`，这里只做「多久以前」的人话化。
 * 解析失败 ≠ 从未上报（前者落 unknown，后者落 never），避免把坏数据说成没上报。
 */
function heartbeatViewOf(rawAt: unknown, nowMs: number): HeartbeatView {
  const at = nonEmptyString(rawAt);
  if (at === null) return { at: null, key: 'myDevices.heartbeat.never', count: null, ms: null };
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return { at, key: 'myDevices.heartbeat.unknown', count: null, ms: null };

  const diff = Math.max(0, nowMs - ms); // 时钟回拨/未来时间按「刚刚」处理，不出现负数
  if (diff < MINUTE_MS) return { at, key: 'myDevices.heartbeat.justNow', count: null, ms };
  if (diff < HOUR_MS) {
    return { at, key: 'myDevices.heartbeat.minutes', count: Math.floor(diff / MINUTE_MS), ms };
  }
  if (diff < DAY_MS) {
    return { at, key: 'myDevices.heartbeat.hours', count: Math.floor(diff / HOUR_MS), ms };
  }
  const days = Math.floor(diff / DAY_MS);
  if (days < ABSOLUTE_AFTER_DAYS) {
    return { at, key: 'myDevices.heartbeat.days', count: days, ms };
  }
  return { at, key: 'myDevices.heartbeat.absolute', count: null, ms };
}

function dateTextOf(at: string | null): string | null {
  if (at === null) return null;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function resolveHeartbeatLabel(
  t: (key: string, ...values: Array<string | number>) => string,
  beat: HeartbeatView,
  nowMs: number,
): string {
  if (beat.key === 'myDevices.heartbeat.absolute') {
    const dateText = dateTextOf(beat.at);
    if (dateText !== null) return t(beat.key, dateText);
    // 极端情形（超出 Date 可表示范围）：退回「多久以前」的天数，仍不撒谎。
    if (beat.ms === null) return t('myDevices.heartbeat.unknown');
    return t('myDevices.heartbeat.days', Math.floor(Math.max(0, nowMs - beat.ms) / DAY_MS));
  }
  return beat.count === null ? t(beat.key) : t(beat.key, beat.count);
}

interface CandidateRow {
  id: string;
  row: Record<string, unknown>;
}

/** 坏行丢弃 + 同 id（大小写不敏感）去重，保留首次出现（后端按 createdAt DESC 返回）。 */
function candidateRowsOf(rows: unknown[]): CandidateRow[] {
  const seen = new Set<string>();
  const out: CandidateRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = nonEmptyString(row.id);
    if (id === null) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, row });
  }
  return out;
}

function deviceOrder(a: MyDeviceRowView, b: MyDeviceRowView): number {
  const onlineRank = (device: MyDeviceRowView): number => (device.status.token === 'online' ? 0 : 1);
  const localRank = (device: MyDeviceRowView): number => (device.isLocal ? 0 : 1);
  if (onlineRank(a) !== onlineRank(b)) return onlineRank(a) - onlineRank(b);
  if (localRank(a) !== localRank(b)) return localRank(a) - localRank(b);
  const left = a.id.toLowerCase();
  const right = b.id.toLowerCase();
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * 把 node/mine 响应 + 本机节点标识前缀映射成「我的设备」视图。
 *
 * - `nodes` 缺失 / 不是数组（也不带数组包络）→ 返回 `null`：调用方显示「不可用」，
 *   **不能**把读取失败说成「0 台设备」。
 * - 空数组 → `state='empty'` 的空态视图（明确为空）。
 * - 坏行（非对象 / id 空）丢弃；同 id 去重。
 * - 本机标记只认前缀**唯一**命中（0/多命中不标，并给 noticeKey）。
 * - 排序：在线优先 → 本机其次 → id 升序。
 * - 能力：节点行自带优先，其次 join `executors`（executors/mine 的 data）；两处都没有
 *   落 missing。join 失败/缺省**不影响**设备行本身（列表照常渲染）。
 * - 解释器池 / 死信计数：只从 join 到的执行器行取，各自三态（见 `interpreterViewOf`
 *   /`deadLetterViewOf`）；join 失败与「明确为空 / 明确为 0」是不同状态。
 */
export function buildMyDevicesView(input: MyDevicesViewInput = {}): MyDevicesView | null {
  const rows = readDeviceRows(input.nodes);
  if (rows === null) return null;

  const nowMs = normalizeNowMs(input.now);
  const locale: MyDevicesLocale = input.locale === 'en' ? 'en' : 'zh';
  const t = createMyDevicesTexts(locale);
  const candidates = candidateRowsOf(rows);
  const executorRows = executorRowIndexOf(input.executors);

  let localDeviceId: string | null = null;
  const local = normalizeLocalInput(input.localNodeId);
  let noticeKey: string | null = null;
  if (candidates.length > 0) {
    if (local.raw === null) noticeKey = 'myDevices.notice.localMissing';
    else if (!local.usable) noticeKey = 'myDevices.notice.prefixTooShort';
    else {
      const prefix = local.raw; // 闭包里 TS 不保留属性窄化，先取局部量
      const hits = candidates.filter((candidate) => candidate.id.toLowerCase().startsWith(prefix));
      if (hits.length === 1) localDeviceId = hits[0].id;
      else if (hits.length === 0) noticeKey = 'myDevices.notice.localUnmatched';
      else noticeKey = 'myDevices.notice.localAmbiguous';
    }
  }

  const devices: MyDeviceRowView[] = candidates.map(({ id, row }) => {
    const isLocal = localDeviceId !== null && id.toLowerCase() === localDeviceId.toLowerCase();
    const labelKey = isLocal ? 'myDevices.label.local' : 'myDevices.label.other';
    const executorRow = resolveExecutorRow(row, executorRows);
    const resolvedCaps = resolveCapabilityRaw(row, executorRow);
    const capabilityView = capabilityViewOf(resolvedCaps.raw);
    const capabilityCount = capabilityView.snapshot === 'missing' ? null : capabilityView.rawKeys.length;
    const beat = heartbeatViewOf(row.lastHeartbeatAt, nowMs);
    const profile = profileViewOf(row.capabilityProfile);
    return {
      id,
      shortId: shortNodeId(id),
      label: t(labelKey),
      labelKey,
      isLocal,
      status: statusViewOf(row.status),
      capabilities: capabilityView,
      capabilitiesSource: resolvedCaps.source,
      capabilityCount,
      interpreters: interpreterViewOf(executorRow),
      deadLetters: deadLetterViewOf(executorRow),
      lastHeartbeatAt: beat.at,
      lastHeartbeatKey: beat.key,
      lastHeartbeatCount: beat.count,
      lastHeartbeatLabel: resolveHeartbeatLabel(t, beat, nowMs),
      profileToken: profile.token,
      profileLabelKey: profile.labelKey,
      profileLabel: t(profile.labelKey),
    };
  });

  devices.sort(deviceOrder);

  const historicalCount = devices.filter(
    (device) => device.status.token === 'orphaned' || device.status.token === 'revoked',
  ).length;
  if (historicalCount > 0 && noticeKey === null) noticeKey = 'myDevices.notice.historical';

  return {
    state: devices.length === 0 ? 'empty' : 'ready',
    devices,
    total: devices.length,
    onlineCount: devices.filter((device) => device.status.online).length,
    historicalCount,
    localDeviceId,
    localNodePrefix: local.raw,
    noticeKey,
    generatedAt: new Date(nowMs).toISOString(),
    locale,
  };
}
