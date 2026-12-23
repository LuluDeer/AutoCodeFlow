/**
 * Git 写操作（stage / unstage / commit / push / switchBranch）确认弹窗与状态反馈的独立 zh/en 文案表。
 * 刻意不碰公共 i18n / texts.ts：这里只服务本切片，增键不污染其它 agent 的写域。
 */
import { getRendererLocale } from '../i18n';

export type GitWriteTextKey =
  | 'stageButton'
  | 'unstageButton'
  | 'commitButton'
  | 'pushButton'
  | 'switchBranchButton'
  | 'switchBranchAria'
  | 'branchSwitchDisabledTitle'
  | 'branchPickerAria'
  | 'branchPickerTitle'
  | 'branchOptionCurrent'
  | 'branchOptionAria'
  | 'branchOptionCurrentAria'
  | 'stageTitle'
  | 'unstageTitle'
  | 'commitTitle'
  | 'pushTitle'
  | 'switchBranchTitle'
  | 'stageSummary'
  | 'unstageSummary'
  | 'commitSummary'
  | 'pushSummary'
  | 'switchBranchSummary'
  | 'switchBranchHint'
  | 'pathsLabel'
  | 'messageLabel'
  | 'messagePlaceholder'
  | 'messageHint'
  | 'messageCount'
  | 'messageRequired'
  | 'messageTooLong'
  | 'confirmStage'
  | 'confirmUnstage'
  | 'confirmCommit'
  | 'confirmPush'
  | 'confirmSwitchBranch'
  | 'pushConfirmLabel'
  | 'pushConfirmAria'
  | 'pushConfirmHint'
  | 'pushTargetLabel'
  | 'pushTargetMissing'
  | 'pushChangeTarget'
  | 'pushDefaultTargetLabel'
  | 'pushRemoteLabel'
  | 'pushRemotePlaceholder'
  | 'pushRemoteMissing'
  | 'pushBranchLabel'
  | 'pushBranchPlaceholder'
  | 'pushBranchMissing'
  | 'pushExplicitHint'
  | 'pushNoOptions'
  | 'pushSelectTargetTitle'
  | 'branchTargetLabel'
  | 'pushDisabledTitle'
  | 'pushAria'
  | 'cancel'
  | 'busy'
  | 'writeErrorPrefix'
  | 'errorUnknown'
  | 'stageAria'
  | 'unstageAria'
  | 'commitAria'
  | 'commitDisabledTitle'
  | 'successStage'
  | 'successUnstage'
  | 'successCommit'
  | 'successCommitDone'
  | 'successPush'
  | 'successPushDone'
  | 'successSwitchBranch'
  | 'pushFeedbackTarget'
  | 'auditStep'
  | 'auditFailed'
  | 'auditMissing'
  | 'missingSession'
  | 'missingBridge'
  | 'fileCount'
  | 'writeDisabledTitle'
  | 'writeDisabledNotice';

export const ZH: Record<GitWriteTextKey, string> = {
  stageButton: '暂存',
  unstageButton: '取消暂存',
  commitButton: '提交已暂存',
  pushButton: '推送',
  switchBranchButton: '切换分支',
  switchBranchAria: '切换当前分支：{0}',
  branchSwitchDisabledTitle: '当前没有可切换的本地分支',
  branchPickerAria: '选择本地分支',
  branchPickerTitle: '本地分支',
  branchOptionCurrent: '当前分支',
  branchOptionAria: '切换到分支 {0}',
  branchOptionCurrentAria: '当前分支：{0}',
  stageTitle: '确认暂存',
  unstageTitle: '确认取消暂存',
  commitTitle: '提交已暂存变更',
  pushTitle: '确认推送到上游',
  switchBranchTitle: '确认切换分支',
  stageSummary: '将暂存 {0} 个文件：',
  unstageSummary: '将取消暂存 {0} 个文件：',
  commitSummary: '将提交 {0} 个已暂存文件',
  pushSummary: '将推送到 {0}',
  switchBranchSummary: '将切换到本地分支 {0}',
  switchBranchHint: '不会自动 stash 或强制切换；请自行处理工作区变更。',
  pathsLabel: '精确路径',
  messageLabel: '提交消息',
  messagePlaceholder: '简述本次提交…',
  messageHint: '必填，最多 200 字（首尾空白自动忽略）',
  messageCount: '{0}/200',
  messageRequired: '请输入提交消息',
  messageTooLong: '提交消息不能超过 200 字',
  confirmStage: '确认暂存',
  confirmUnstage: '确认取消暂存',
  confirmCommit: '确认提交',
  confirmPush: '确认推送',
  confirmSwitchBranch: '确认切换',
  pushConfirmLabel: '输入 push 以确认',
  pushConfirmAria: '输入小写 push 以确认推送到 {0}',
  pushConfirmHint: '必须输入小写 push 后才能确认推送',
  pushTargetLabel: '上游目标',
  pushTargetMissing: '未配置上游分支',
  pushChangeTarget: '改目标',
  pushDefaultTargetLabel: '默认目标',
  pushRemoteLabel: '远程仓库',
  pushRemotePlaceholder: '选择远程仓库',
  pushRemoteMissing: '没有可用的远程仓库',
  pushBranchLabel: '本地分支',
  pushBranchPlaceholder: '选择本地分支',
  pushBranchMissing: '没有可用的本地分支',
  pushExplicitHint: '选择远程仓库与本地分支后确认；不会修改 upstream。',
  pushNoOptions: '没有可用的远程或本地分支，无法推送。',
  pushSelectTargetTitle: '未配置上游分支，可选择远程与本地分支推送',
  branchTargetLabel: '目标分支',
  pushDisabledTitle: '未配置上游分支',
  pushAria: '推送到 {0}',
  cancel: '取消',
  busy: '正在写入…',
  writeErrorPrefix: '操作失败：{0}',
  errorUnknown: '未知错误，请重试',
  stageAria: '暂存 {0}',
  unstageAria: '取消暂存 {0}',
  commitAria: '提交已暂存（{0} 个文件）',
  commitDisabledTitle: '没有已暂存的文件可提交',
  successStage: '已暂存 {0} 个文件',
  successUnstage: '已取消暂存 {0} 个文件',
  successCommit: '已提交 {0}',
  successCommitDone: '已提交已暂存变更',
  successPush: '已推送到 {0}',
  successPushDone: '已推送',
  successSwitchBranch: '已切换到 {0}',
  pushFeedbackTarget: '目标：{0}',
  auditStep: '审计步骤：{0}',
  auditFailed: '审计未完成（步骤：{0}）',
  auditMissing: '审计未完成',
  missingSession: '当前会话未就绪，无法执行 Git 写操作',
  missingBridge: '当前版本不支持 Git 写操作，请升级桌面客户端',
  fileCount: '共 {0} 个文件',
  writeDisabledTitle: 'Git 写操作已在设置中关闭',
  writeDisabledNotice: 'Git 写操作已在设置中关闭；可在「设置 → 常规 → 偏好与通知」中重新开启。',
};

export const EN: Record<GitWriteTextKey, string> = {
  stageButton: 'Stage',
  unstageButton: 'Unstage',
  commitButton: 'Commit staged',
  pushButton: 'Push',
  switchBranchButton: 'Switch branch',
  switchBranchAria: 'Switch current branch: {0}',
  branchSwitchDisabledTitle: 'No local branches available to switch',
  branchPickerAria: 'Select a local branch',
  branchPickerTitle: 'Local branches',
  branchOptionCurrent: 'Current branch',
  branchOptionAria: 'Switch to branch {0}',
  branchOptionCurrentAria: 'Current branch: {0}',
  stageTitle: 'Stage changes',
  unstageTitle: 'Unstage changes',
  commitTitle: 'Commit staged changes',
  pushTitle: 'Confirm push to upstream',
  switchBranchTitle: 'Confirm branch switch',
  stageSummary: 'Stage {0} file(s):',
  unstageSummary: 'Unstage {0} file(s):',
  commitSummary: 'Commit {0} staged file(s)',
  pushSummary: 'Push to {0}',
  switchBranchSummary: 'Switch to local branch {0}',
  switchBranchHint: 'No automatic stash or force switch; handle workspace changes yourself.',
  pathsLabel: 'Exact paths',
  messageLabel: 'Commit message',
  messagePlaceholder: 'Briefly describe this commit…',
  messageHint: 'Required, up to 200 characters (leading/trailing whitespace ignored)',
  messageCount: '{0}/200',
  messageRequired: 'Enter a commit message',
  messageTooLong: 'Commit message must be 200 characters or fewer',
  confirmStage: 'Confirm stage',
  confirmUnstage: 'Confirm unstage',
  confirmCommit: 'Confirm commit',
  confirmPush: 'Confirm push',
  confirmSwitchBranch: 'Confirm switch',
  pushConfirmLabel: 'Type push to confirm',
  pushConfirmAria: 'Type lowercase push to confirm push to {0}',
  pushConfirmHint: 'Type lowercase push to enable push confirmation',
  pushTargetLabel: 'Upstream target',
  pushTargetMissing: 'No upstream branch configured',
  pushChangeTarget: 'Change target',
  pushDefaultTargetLabel: 'Default target',
  pushRemoteLabel: 'Remote',
  pushRemotePlaceholder: 'Select a remote',
  pushRemoteMissing: 'No remotes available',
  pushBranchLabel: 'Local branch',
  pushBranchPlaceholder: 'Select a local branch',
  pushBranchMissing: 'No local branches available',
  pushExplicitHint: 'Select a remote and a local branch to confirm; upstream is not changed.',
  pushNoOptions: 'No remotes or local branches available; cannot push.',
  pushSelectTargetTitle: 'No upstream configured; choose a remote and a local branch to push',
  branchTargetLabel: 'Target branch',
  pushDisabledTitle: 'No upstream branch configured',
  pushAria: 'Push to {0}',
  cancel: 'Cancel',
  busy: 'Writing…',
  writeErrorPrefix: 'Operation failed: {0}',
  errorUnknown: 'Unknown error, please try again',
  stageAria: 'Stage {0}',
  unstageAria: 'Unstage {0}',
  commitAria: 'Commit staged ({0} files)',
  commitDisabledTitle: 'No staged files to commit',
  successStage: 'Staged {0} file(s)',
  successUnstage: 'Unstaged {0} file(s)',
  successCommit: 'Committed {0}',
  successCommitDone: 'Committed staged changes',
  successPush: 'Pushed to {0}',
  successPushDone: 'Pushed',
  successSwitchBranch: 'Switched to {0}',
  pushFeedbackTarget: 'Target: {0}',
  auditStep: 'Audit step: {0}',
  auditFailed: 'Audit incomplete (step: {0})',
  auditMissing: 'Audit incomplete',
  missingSession: 'No active session; cannot write to Git',
  missingBridge: 'This client version cannot write to Git; please update the desktop app',
  fileCount: '{0} file(s)',
  writeDisabledTitle: 'Git write operations are disabled in settings',
  writeDisabledNotice: 'Git write operations are disabled in settings. Re-enable them in Settings → General → Preferences & Notifications.',
};

/** 极简占位替换；按当前渲染语言分表，缺参留空串。 */
export function tGitWrite(key: GitWriteTextKey, ...args: Array<string | number>): string {
  const table = getRendererLocale() === 'en' ? EN : ZH;
  return table[key].replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}
