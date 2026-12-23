/** 中台操作台门禁切片独立文案：不碰 i18n.ts（size-caps 零余额文件）。 */
import { resolveRendererLocale } from '../i18n';

const ZH = {
  'gate.adminRequired': '需要管理员权限',
  'gate.approvals': '审批授权/拒绝需要管理员权限；当前账号为普通用户（USER）。',
  'gate.sop': 'SOP 发布与指派需要管理员权限；当前账号为普通用户（USER）。',
  'gate.config': '配置键查询需要管理员权限；当前账号为普通用户（USER）。',
  'gate.executorAssign': '指派入口需要管理员权限；当前账号为普通用户（USER）。',
  'approval.confirmDeny': '确认拒绝',
  'sop.bump': '版本档位',
  'sop.bump.patch': '修订（patch）',
  'sop.bump.minor': '次版本（minor）',
  'sop.bump.major': '主版本（major）',
  'sop.changelog': '变更说明',
  'sop.changelogPlaceholder': '必填：本次发布改了什么',
  'sop.changelogRequired': '发布前必须填写变更说明。',
  'sop.assignee': '已选执行器',
  'sop.assignReady': '版本与执行器已预填，可直接指派。',
  'sop.assignNeedExecutor': '请先在执行器列表点「指派到此 SOP」。',
  'config.preset': '常用配置键',
  'config.presetHint': '选择常用键会自动填入查询框。',
  'executor.emptyHint': '暂无在线执行器。请到「我的设备」注册本机设备，或联系管理员添加执行器后再指派 SOP。',
} as const;

const EN: Record<keyof typeof ZH, string> = {
  'gate.adminRequired': 'Administrator required',
  'gate.approvals': 'Granting/denying approvals requires the administrator role; the current account is a regular user.',
  'gate.sop': 'Publishing and assigning SOPs requires the administrator role; the current account is a regular user.',
  'gate.config': 'Querying config keys requires the administrator role; the current account is a regular user.',
  'gate.executorAssign': 'Assignment requires the administrator role; the current account is a regular user.',
  'approval.confirmDeny': 'Confirm deny',
  'sop.bump': 'Version bump',
  'sop.bump.patch': 'Patch',
  'sop.bump.minor': 'Minor',
  'sop.bump.major': 'Major',
  'sop.changelog': 'Changelog',
  'sop.changelogPlaceholder': 'Required: describe what changed in this release',
  'sop.changelogRequired': 'A changelog is required before publishing.',
  'sop.assignee': 'Selected executor',
  'sop.assignReady': 'Version and executor are prefilled; you can assign now.',
  'sop.assignNeedExecutor': 'Pick an executor from the list first ("Assign to this SOP").',
  'config.preset': 'Common config keys',
  'config.presetHint': 'Selecting a key fills the query box automatically.',
  'executor.emptyHint': 'No executor is online yet. Register this machine under "My devices" or ask an administrator to add one before assigning an SOP.',
};

export type GateTextKey = keyof typeof ZH;

let forcedLocale: 'zh' | 'en' | null = null;

/** 测试/宿主可固定语言；不传时跟随 navigator.language。 */
export function setGateLocale(locale: 'zh' | 'en' | null): void {
  forcedLocale = locale;
}

function isEnglish(): boolean {
  if (forcedLocale) return forcedLocale === 'en';
  return resolveRendererLocale(() => navigator.language) === 'en';
}

export function tGate(key: GateTextKey, ...args: Array<string | number>): string {
  const raw: string = isEnglish() ? EN[key] : ZH[key];
  let result = raw;
  args.forEach((value, index) => {
    result = result.replace(`{${index}}`, String(value));
  });
  return result;
}
