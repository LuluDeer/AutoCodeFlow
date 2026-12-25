const {
  resolveEffectivePreset,
  resolveAgentAxis,
  fieldErrorProps,
  normalizeHostPlatform,
  guiSupportedOnHostPlatform,
  currentHostPlatformHint,
} = await import('./agent-matrix.ts');

const eq = (got, want, msg) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`agent-matrix.selftest: ${msg} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
  }
};

eq(resolveEffectivePreset('standard'), 'standard', 'standard 预设保留');
eq(resolveEffectivePreset('minimal'), 'minimal', 'minimal 预设保留');
eq(resolveEffectivePreset('developer'), 'minimal', '未实现预设回落 minimal');
eq(resolveEffectivePreset(undefined), 'minimal', '缺省预设回落 minimal');

eq(resolveAgentAxis('minimal', '', 'codeExecution'), { value: 'off', inherited: true }, 'minimal 默认 codeExecution=off');
eq(resolveAgentAxis('standard', '', 'codeExecution'), { value: 'sandbox', inherited: true }, 'standard 默认 codeExecution=sandbox');
eq(resolveAgentAxis('standard', '', 'hostAccess'), { value: 'none', inherited: true }, 'standard 默认 hostAccess=none');
eq(resolveAgentAxis('standard', '', 'taskExecution'), { value: 'deploy-only', inherited: true }, 'standard 默认 taskExecution=deploy-only');
eq(resolveAgentAxis('minimal', 'sandbox', 'codeExecution'), { value: 'sandbox', inherited: false }, '显式覆盖 sandbox 生效');
eq(resolveAgentAxis('minimal', 'host', 'codeExecution'), { value: 'off', inherited: false }, '未实现覆盖 host 回落预设默认');
eq(resolveAgentAxis('standard', 'app-scoped', 'hostAccess'), { value: 'app-scoped', inherited: false }, 'app-scoped 覆盖生效');
eq(resolveAgentAxis('standard', 'isolated-runner', 'taskExecution'), { value: 'isolated-runner', inherited: false }, 'isolated-runner 覆盖生效');

eq(fieldErrorProps({}, 'adminApiUrl'), { className: 'input' }, '无错时不加 error/aria-invalid');
eq(
  fieldErrorProps({ adminApiUrl: 'bad url' }, 'adminApiUrl'),
  { className: 'input error', 'aria-invalid': true, 'aria-describedby': 'cfgx-err-adminApiUrl' },
  '有错时附加 error + aria-invalid + aria-describedby',
);
eq(
  fieldErrorProps({ agentAllowedDomains: 'bad' }, 'agentAllowedDomains', 'input cfg-list-input'),
  { className: 'input cfg-list-input error', 'aria-invalid': true, 'aria-describedby': 'cfgx-err-agentAllowedDomains' },
  '自定义基类保留并追加 error',
);

// ─────────── C15：GUI 能力的平台口径（渲染层副本 ⇄ 主进程真值逐平台对拍） ───────────
// 为什么要有对拍：renderer 的判据按 node ESM 解析限制做了一份小副本，
// 「记得同步」是不可靠的——这里直接 import 主进程的纯函数，改一边漏另一边就红。

eq(guiSupportedOnHostPlatform('win32'), true, 'win32 支持本机 GUI');
eq(guiSupportedOnHostPlatform('linux'), true, 'linux 支持本机 GUI');
eq(guiSupportedOnHostPlatform('darwin'), false, 'darwin 不支持本机 GUI（诚实边界）');
eq(guiSupportedOnHostPlatform('freebsd'), false, '未知平台按不支持');
eq(guiSupportedOnHostPlatform(undefined), false, '缺失平台按不支持');
// node（≥21 起有 web 标准 navigator，其 platform 由宿主 OS 派生）与 Electron renderer
// 都调用同一个入口：这里只钉「不抛且归一结果在封闭集合内」，不钉具体 OS
// （CI 在 macOS / Windows / Linux 三种 runner 上都跑这一份断言）。
eq(
  ['win32', 'linux', 'darwin', 'other'].includes(currentHostPlatformHint()),
  true,
  '平台线索归一后必须落在 win32/linux/darwin/other 内',
);

const UA_HINTS = [
  ['MacIntel', 'darwin'],
  ['Win32', 'win32'],
  ['Linux x86_64', 'linux'],
  ['Macintosh; Intel Mac OS X 15_0', 'darwin'],
  ['Windows NT 10.0; Win64; x64', 'win32'],
];
for (const [raw, want] of UA_HINTS) {
  eq(normalizeHostPlatform(raw), want, `UA 线索 ${raw} → ${want}`);
}

const MAIN_GUI_CAPABILITY = await import('../../../main/agent/gui-capability.ts');
for (const platform of ['win32', 'linux', 'darwin', 'freebsd', '', undefined]) {
  eq(
    normalizeHostPlatform(platform),
    MAIN_GUI_CAPABILITY.normalizeGuiHostPlatform(platform),
    `平台 ${String(platform)} 的归一结果与主进程一致`,
  );
  eq(
    guiSupportedOnHostPlatform(platform),
    MAIN_GUI_CAPABILITY.guiSupportedOnPlatform(platform),
    `平台 ${String(platform)} 的支持判据与主进程一致`,
  );
}
// UA 线索归一后的判据必须与「主进程收到该平台真值」同结论。
for (const [raw] of UA_HINTS) {
  eq(
    guiSupportedOnHostPlatform(raw),
    MAIN_GUI_CAPABILITY.guiSupportedOnPlatform(normalizeHostPlatform(raw)),
    `UA 线索 ${raw} 的支持判据与主进程同平台结论一致`,
  );
}
eq(
  typeof MAIN_GUI_CAPABILITY.guiUnavailableReason('darwin'),
  'string',
  '主进程给出 darwin 不可用原因（设置页文案与能力回报同源）',
);

console.log('agent-matrix selftest passed');
