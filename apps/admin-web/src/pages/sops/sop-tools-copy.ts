/**
 * SOP 交互运行器与版本对比入口的自包含双语文案字典。
 *
 * 与 `SopInteractiveRunnerModal`、`SopRevisionDiffModal` 保持同一模式：
 * 直接随 `useTranslation().i18n.language` 切换中英文，不改动全局
 * `i18n/units.generated.ts` 或 `locales/*`，避免产生未登记的 `t()` 键。
 */
import { useTranslation } from 'react-i18next';

export type SopToolsLang = 'zh' | 'en';

export interface SopToolsCopy {
  runBtn: string;
  runShort: string;
  runRowTip: string;
  runDetailTip: string;
  runRowAria: (slug: string) => string;
  diffBtn: string;
  diffShort: string;
  debugBtn: string;
  debugDetailTip: string;
  diffRowTip: string;
  diffDetailTip: string;
  diffWorkingCopyTip: string;
  diffNoVersionTip: string;
  diffNeedTwoVersionsTip: string;
  diffRowAria: (slug: string) => string;
  versionsCompareBtn: string;
  versionsCompareTip: string;
  diffWorkingCopyBtn: string;
  diffColTitle: string;
  diffVersionRowBtn: string;
  diffVersionRowTip: (fromVersion: string, toVersion: string) => string;
  workingCopyLabel: string;
  publishedVersionLabel: (version: string) => string;
}

export const SOP_TOOLS_COPY: Record<SopToolsLang, SopToolsCopy> = {
  zh: {
    runBtn: '交互运行',
    runShort: '运行',
    runRowTip: '交互式演练、参数填报与工作台一键启动',
    runDetailTip: '打开 SOP 交互运行器（参数表单、风控检查、流程图与工作台启动）',
    runRowAria: (slug) => `交互运行 SOP ${slug}`,
    diffBtn: '版本对比',
    diffShort: '对比',
    debugBtn: '调试与校验',
    debugDetailTip: '打开 SOP 步骤调试器（参数校验、依赖图检查与模拟步进）',
    diffRowTip: '版本结构化对比与安全变更审计',
    diffDetailTip: '对比不同已发布版本的契约、步骤与安全变更告警',
    diffWorkingCopyTip: '对比当前工作副本与最新已发布版本的差异与风险',
    diffNoVersionTip: '尚未发布版本，发布后可进行版本对比',
    diffNeedTwoVersionsTip: '至少需要两个已发布版本才能对比历史修订',
    diffRowAria: (slug) => `对比 SOP ${slug} 的版本差异`,
    versionsCompareBtn: '版本对比与审计',
    versionsCompareTip: '选择任意两个已发布版本进行结构化差异与安全审计',
    diffWorkingCopyBtn: '对比工作副本',
    diffColTitle: '对比',
    diffVersionRowBtn: '对比',
    diffVersionRowTip: (fromVersion, toVersion) => `对比 ${fromVersion} → ${toVersion}`,
    workingCopyLabel: '工作副本',
    publishedVersionLabel: (version) => `v${version}`,
  },
  en: {
    runBtn: 'Interactive Run',
    runShort: 'Run',
    runRowTip: 'Dry-run checklist, parameter form & launch in Workbench',
    runDetailTip: 'Open interactive SOP runner (params, pre-flight checks, flow & launch)',
    runRowAria: (slug) => `Run SOP ${slug} interactively`,
    diffBtn: 'Version Diff',
    diffShort: 'Diff',
    debugBtn: 'Debug / Validate',
    debugDetailTip: 'Open SOP step debugger (parameter validation, flow checks & dry-run stepping)',
    diffRowTip: 'Compare published revisions & security audit',
    diffDetailTip: 'Compare frontmatter, steps & security risk alerts across revisions',
    diffWorkingCopyTip: 'Preview diff & risk alerts between working copy and latest published version',
    diffNoVersionTip: 'No published versions yet — publish first to compare revisions',
    diffNeedTwoVersionsTip: 'At least two published versions are required to compare revisions',
    diffRowAria: (slug) => `Compare revisions for SOP ${slug}`,
    versionsCompareBtn: 'Compare Revisions',
    versionsCompareTip: 'Compare any two published revisions with security audit alerts',
    diffWorkingCopyBtn: 'Diff Working Copy',
    diffColTitle: 'Diff',
    diffVersionRowBtn: 'Diff',
    diffVersionRowTip: (fromVersion, toVersion) => `Compare ${fromVersion} → ${toVersion}`,
    workingCopyLabel: 'Working copy',
    publishedVersionLabel: (version) => `v${version}`,
  },
};

export function resolveSopToolsLang(language?: string): SopToolsLang {
  return language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function useSopToolsCopy(): SopToolsCopy {
  const { i18n } = useTranslation();
  return SOP_TOOLS_COPY[resolveSopToolsLang(i18n.language)];
}
