/**
 * 离线诊断卡片专属文案（zh/en 成对）。
 * 不碰 texts.ts / texts-session.ts（他切片拥有）；缺键回退键名，口径与 lt 一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH: Record<string, TextEntry> = {
  'diag.failure.title': '任务失败',
  'diag.failure.stage': '失败阶段',
  'diag.failure.root': '根因',
  'diag.failure.original': '原始错误',
  'diag.failure.steps': (n) => `已做 ${n} 步`,
  'diag.failure.step': '失败步骤定位',
  'diag.failure.stepValue': (n) => `#${n}`,
  'diag.failure.noStep': '未定位到具体步骤',
  'diag.failure.retryable': '可重试',
  'diag.failure.notRetryable': '需先处理根因',
  'diag.failure.gotoConfig': '去配置模型',
  'diag.failure.relaunch': '重新发起',
  'diag.stall.title': '任务可能已卡住',
  'diag.stall.hint': (m) => `活跃状态已超过 ${m} 分钟未更新，可取消后重发`,
  'diag.stall.cancel': '取消重发',
  'diag.stage.preflight': '预检',
  'diag.stage.plan': '规划',
  'diag.stage.trial': '试跑',
  'diag.stage.verify': '验收',
  'diag.stage.run': '执行',
  'diag.runStage.queued': '排队等待',
  'diag.runStage.waitingApproval': '等待你的确认',
  'diag.runStage.plan': '正在规划',
  'diag.runStage.read': '正在读取工作区',
  'diag.runStage.tool': '正在调用工具',
  'diag.runStage.write': '正在写入文件',
  'diag.runStage.trial': '正在试跑',
  'diag.runStage.verify': '正在验收',
  'diag.runStage.file': '正在整理产物',
  'diag.runStage.processing': '正在处理',
  'diag.hint.llm_unauthorized': '密钥无效，去配置模型',
  'diag.hint.llm_unreachable': '模型服务不可达，检查连接后重试',
  'diag.hint.approval_denied': '审批被拒绝，可重新发起',
  'diag.hint.aborted': '已取消，可重新发起',
  'diag.hint.tool_failed': '试跑失败，检查方案后重新发起',
  'diag.hint.executor_restart': '执行器已重启，请重新发起',
  'diag.hint.unknown': '任务失败，查看原因后重新发起',
  'diag.result.aria': '结果操作',
  'diag.result.viewArtifacts': '查看产物',
  'diag.result.copy': '复制结论',
  'diag.result.copyOk': '结论已复制',
  'diag.result.copyFail': '复制失败',
  'diag.result.copyUnavailable': '当前桥不支持复制，请更新执行器桌面端',
};

const EN: Record<string, TextEntry> = {
  'diag.failure.title': 'Task failed',
  'diag.failure.stage': 'Failed stage',
  'diag.failure.root': 'Root cause',
  'diag.failure.original': 'Original error',
  'diag.failure.steps': (n) => `${n} step(s) done`,
  'diag.failure.step': 'Failed step',
  'diag.failure.stepValue': (n) => `#${n}`,
  'diag.failure.noStep': 'No specific step located',
  'diag.failure.retryable': 'Retryable',
  'diag.failure.notRetryable': 'Resolve the cause first',
  'diag.failure.gotoConfig': 'Configure model',
  'diag.failure.relaunch': 'Relaunch',
  'diag.stall.title': 'This task may be stuck',
  'diag.stall.hint': (m) => `No updates for over ${m} minutes while active. Cancel and relaunch.`,
  'diag.stall.cancel': 'Cancel and relaunch',
  'diag.stage.preflight': 'Preflight',
  'diag.stage.plan': 'Planning',
  'diag.stage.trial': 'Trial run',
  'diag.stage.verify': 'Verification',
  'diag.stage.run': 'Run',
  'diag.runStage.queued': 'Queued',
  'diag.runStage.waitingApproval': 'Waiting for your approval',
  'diag.runStage.plan': 'Planning',
  'diag.runStage.read': 'Reading workspace',
  'diag.runStage.tool': 'Calling tool',
  'diag.runStage.write': 'Writing files',
  'diag.runStage.trial': 'Running a trial',
  'diag.runStage.verify': 'Verifying',
  'diag.runStage.file': 'Preparing artifacts',
  'diag.runStage.processing': 'Working',
  'diag.hint.llm_unauthorized': 'Invalid API key. Configure the model.',
  'diag.hint.llm_unreachable': 'Model service unreachable. Check the connection and retry.',
  'diag.hint.approval_denied': 'Approval denied. You can relaunch.',
  'diag.hint.aborted': 'Cancelled. You can relaunch.',
  'diag.hint.tool_failed': 'Trial run failed. Review the plan and relaunch.',
  'diag.hint.executor_restart': 'The executor restarted. Please relaunch.',
  'diag.hint.unknown': 'Task failed. Review the cause and relaunch.',
  'diag.result.aria': 'Result actions',
  'diag.result.viewArtifacts': 'View artifacts',
  'diag.result.copy': 'Copy result',
  'diag.result.copyOk': 'Result copied',
  'diag.result.copyFail': 'Copy failed',
  'diag.result.copyUnavailable': 'Copy is unavailable in this bridge; update the desktop executor',
};

/** 与 texts.ts 同口径：缺键回退键名；SSR/selftest 无 navigator 时按 zh。 */
export function tDiag(key: string, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
