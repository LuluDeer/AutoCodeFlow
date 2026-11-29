/** 连接分区独立文案：不碰 texts.ts，避免与其他切片抢写。 */
const ZH = {
  'connection.title': '连接中台',
  'connection.state.unconfigured': '未配置',
  'connection.state.connecting': '连接中',
  'connection.state.connected': '已连接',
  'connection.state.unreachable': '不可达',
  'connection.state.auth_invalid': '鉴权失败',
  'connection.reason.not_probed': '配置已保存，等待首次探活',
  'connection.reason.network': '网络不可达',
  'connection.reason.unauthorized': '401 鉴权失败',
  'connection.reason.version': '版本不兼容',
  'connection.reason.timeout': '探活超时',
  'connection.reason.ok': '连接正常',
  'connection.reason.unconfigured': '尚未配置中台',
  'connection.reconnect': '重新连接',
  'connection.reconnecting': '正在重新连接…',
  'connection.checkedAt': '最近探活：{0}',
  'connection.relayHint': '会话模型经中台转发',
  'connection.programs.title': '本机程序',
  'connection.programs.refresh': '刷新',
  'connection.programs.refreshing': '刷新中…',
  'connection.programs.empty': '暂无本机程序',
  'connection.programs.name': '名称',
  'connection.programs.status': '状态',
  'connection.programs.address': '地址',
  'connection.bridgeMissing': '中台连接桥不可用，请更新执行器桌面端',
} as const;

const EN: Record<keyof typeof ZH, string> = {
  'connection.title': 'Platform connection',
  'connection.state.unconfigured': 'Not configured',
  'connection.state.connecting': 'Connecting',
  'connection.state.connected': 'Connected',
  'connection.state.unreachable': 'Unreachable',
  'connection.state.auth_invalid': 'Auth invalid',
  'connection.reason.not_probed': 'Configured, waiting for first probe',
  'connection.reason.network': 'Network unreachable',
  'connection.reason.unauthorized': '401 unauthorized',
  'connection.reason.version': 'Version incompatible',
  'connection.reason.timeout': 'Probe timed out',
  'connection.reason.ok': 'Connected',
  'connection.reason.unconfigured': 'Platform is not configured',
  'connection.reconnect': 'Reconnect',
  'connection.reconnecting': 'Reconnecting…',
  'connection.checkedAt': 'Last probe: {0}',
  'connection.relayHint': 'Session model is forwarded via platform',
  'connection.programs.title': 'Local programs',
  'connection.programs.refresh': 'Refresh',
  'connection.programs.refreshing': 'Refreshing…',
  'connection.programs.empty': 'No local programs',
  'connection.programs.name': 'Name',
  'connection.programs.status': 'Status',
  'connection.programs.address': 'Address',
  'connection.bridgeMissing': 'Connection bridge unavailable; update the desktop executor',
};

export type ConnTextKey = keyof typeof ZH;

let forcedLocale: 'zh' | 'en' | null = null;

/** 测试/宿主可固定语言；不传时跟随 navigator.language。 */
export function setConnLocale(locale: 'zh' | 'en' | null): void {
  forcedLocale = locale;
}

function isEnglish(): boolean {
  if (forcedLocale) return forcedLocale === 'en';
  if (typeof navigator === 'undefined') return false;
  return typeof navigator.language === 'string' && /^en\b/i.test(navigator.language);
}

export function tConn(key: ConnTextKey, ...args: Array<string | number>): string {
  const raw: string = isEnglish() ? EN[key] : ZH[key];
  let result = raw;
  args.forEach((value, index) => {
    result = result.replace(`{${index}}`, String(value));
  });
  return result;
}
