/**
 * runner 失败分类自检：401 / 拒绝 / 取消 / 重启 / 不可达 / 阶段定位 / 敏感信息不进 hint。
 * 只驱动 classifyLocalFailure / stageFromSteps 纯函数，不起会话、不发 IPC。
 */
import * as assert from 'node:assert/strict';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-offline-diag-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import { classifyLocalFailure, stageFromSteps } from './runner';
import type { LocalStep } from './types';

const step = (seq: number, kind: LocalStep['kind'], toolName?: string): LocalStep => ({
  seq,
  kind,
  summary: `step-${seq}`,
  timestamp: '2026-11-29T00:00:00.000Z',
  ...(toolName ? { toolName } : {}),
});

let checks = 0;
const eq = (got: unknown, want: unknown, msg: string): void => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};
const ok = (cond: boolean, msg: string): void => {
  checks += 1;
  assert.ok(cond, msg);
};

// ① provider 401 → llm_unauthorized，需先配置，hint 固定
const unauthorized = classifyLocalFailure(new Error('llm relay failed (status=401)'), {
  steps: [step(1, 'plan')],
});
eq(unauthorized.code, 'llm_unauthorized', '401 分类');
eq(unauthorized.retryable, false, '401 不可直接重试');
eq(unauthorized.stage, 'plan', '401 阶段来自最后一步');
eq(unauthorized.stepSeq, 1, '401 失败步骤定位');

// ② 审批拒绝 → approval_denied，阶段钉在 trial
const denied = classifyLocalFailure(new Error('用户拒绝执行试跑'), {
  steps: [step(1, 'plan'), step(2, 'tool', 'local.trialRun')],
});
eq(denied.code, 'approval_denied', '拒绝分类');
eq(denied.stage, 'trial', '拒绝阶段为试跑');
eq(denied.stepSeq, 2, '拒绝定位到试跑步骤');
eq(denied.retryable, true, '拒绝后可重新发起');

// ③ 取消 → aborted（信号与文案两条路径）
const controller = new AbortController();
controller.abort();
eq(classifyLocalFailure(new Error('anything'), { signal: controller.signal }).code, 'aborted', 'abort 信号分类');
eq(classifyLocalFailure(new Error('用户取消'), {}).code, 'aborted', '取消文案分类');
eq(classifyLocalFailure(new Error('x'), { cancelled: true }).code, 'aborted', '取消终态分类');

// ④ 敏感信息绝不进入 code/hint
const secret = 'sk-abcdefghijklmnop status=401 http://secret.local/v1 /Users/me/token';
const leaked = classifyLocalFailure(new Error(secret), { steps: [step(3, 'plan')] });
eq(leaked.code, 'llm_unauthorized', '含敏感串仍是 401 分类');
ok(!/sk-|http:\/\/|\/Users\/|secret\.local|\/v1/.test(leaked.hint), 'hint 无 token/URL/绝对路径');
eq(leaked.hint, '密钥无效，去配置模型', 'hint 为固定短句');

// ⑤ 其它稳定码
eq(classifyLocalFailure(new Error('fetch failed ECONNREFUSED'), {}).code, 'llm_unreachable', '不可达分类');
eq(classifyLocalFailure(new Error('执行器已重启，任务中断'), {}).code, 'executor_restart', '重启分类');
eq(classifyLocalFailure(new Error('试跑 exit code 2'), {}).code, 'tool_failed', '工具失败分类');
eq(classifyLocalFailure(new Error('something odd'), {}).code, 'unknown', '兜底分类');

// ⑥ 阶段反推
eq(stageFromSteps([step(1, 'tool', 'local.preflight')]), 'preflight', '预检阶段');
eq(stageFromSteps([step(1, 'plan')]), 'plan', '规划阶段');
eq(stageFromSteps([step(1, 'trial')]), 'trial', '试跑阶段');
eq(stageFromSteps([step(1, 'verify')]), 'verify', '验收阶段');
eq(stageFromSteps([step(1, 'assistant')]), 'run', '结论步不算阶段');
eq(stageFromSteps([]), 'run', '空步骤回落 run');

console.log(`offline-diag.selftest OK: ${checks} assertions`);
