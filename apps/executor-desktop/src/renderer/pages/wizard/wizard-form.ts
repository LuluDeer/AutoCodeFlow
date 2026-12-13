/**
 * 向导表单与「跳过，仅本地使用」载荷的纯逻辑。
 *
 * WZ-01（R381 真机审计）：重跑向导点「跳过」原实现用 `DEFAULT_FORM` 整包
 * 覆盖已存配置，导致 adminApiUrl / 名称 / token / 对外地址 / 下载源 / 端口
 * 全部被清空。跳过是「先本地用」而不是「重置平台配置」，因此：
 *   · 已配置机器（saved.configured === true）保留已落盘字段，只把
 *     autoStartExecutor 关掉（跳过执行器健康判定/平台注册）；
 *   · 全新机器仍走本地默认，只关闭两个自启开关。
 *
 * 本模块不 import React / Electron，供 selftest 直接驱动。
 */

export interface WizardForm {
  adminApiUrl: string;
  executorName: string;
  executorPort: number;
  executorAddressPublic: string;
  executorToken: string;
  /** '' = 官方源；非空 = 镜像 base URL。 */
  uvPythonInstallMirror: string;
  pullMode: boolean;
  autoStartExecutor: boolean;
  autoStart: boolean;
}

export interface BuildSkipPayloadInput {
  /** config:get 的返回（token 已掩码）；null = 还没读到/读取失败。 */
  saved: Record<string, unknown> | null;
  /** 首次安装的默认表单（Wizard.tsx 的 DEFAULT_FORM）。 */
  fresh: WizardForm;
  /** 本向导将保存的监听地址（wizardBindHost 的结果）。 */
  bindHost: string;
}

function savedString(saved: Record<string, unknown>, key: string, fallback: string): string {
  const value = saved[key];
  return typeof value === 'string' ? value : fallback;
}

function savedNumber(saved: Record<string, unknown>, key: string, fallback: number): number {
  const value = saved[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function savedBoolean(saved: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = saved[key];
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * 构造 config:save-and-close-wizard 的跳过载荷。
 *
 * 已配置机器从**已落盘配置**取值（而不是当前表单）——用户即使在第 2/3 步
 * 改过字段又退回第 1 步点跳过，也不应把半途编辑写回；跳过只表达「保持原样，
 * 仅关闭自动运行」。全新机器则沿用现有行为：本地默认 + 两个自启关闭。
 */
export function buildSkipPayload(input: BuildSkipPayloadInput): Record<string, unknown> {
  const { saved, fresh, bindHost } = input;
  const configured = saved?.configured === true;

  const base: WizardForm = configured && saved
    ? {
        adminApiUrl: savedString(saved, 'adminApiUrl', fresh.adminApiUrl),
        executorName: savedString(saved, 'executorName', fresh.executorName),
        executorPort: savedNumber(saved, 'executorPort', fresh.executorPort),
        executorAddressPublic: savedString(saved, 'executorAddressPublic', fresh.executorAddressPublic),
        // getAllMasked 返回 '******' 时，config-store.save 会映射为「保留已存 token」。
        executorToken: savedString(saved, 'executorToken', fresh.executorToken),
        uvPythonInstallMirror: savedString(saved, 'uvPythonInstallMirror', fresh.uvPythonInstallMirror),
        pullMode: savedBoolean(saved, 'pullMode', fresh.pullMode),
        autoStartExecutor: false,
        // 保留原自启配置：跳过只关「应用启动时自动运行执行器」，不动开机自启。
        autoStart: savedBoolean(saved, 'autoStart', fresh.autoStart),
      }
    : { ...fresh, autoStartExecutor: false, autoStart: false };

  return {
    ...base,
    // 语义唯一：跳过 = 不自动启动执行器（离线用户不需要平台注册/健康判定）。
    autoStartExecutor: false,
    executorHost: bindHost,
    maxConcurrentTasks: configured && saved
      ? savedNumber(saved, 'maxConcurrentTasks', 10)
      : 10,
    workDir: '',
    logLevel: configured && saved
      ? savedString(saved, 'logLevel', 'info')
      : 'info',
  };
}
