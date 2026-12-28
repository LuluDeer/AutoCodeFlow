/**
 * 会话导出小按钮（C8 的可选 UI 外壳）：只做"点了就导出"，不含任何业务逻辑。
 *
 * 文案由调用方注入（`label` / `jsonLabel`），因为本切片**不改** `employee/texts.ts`
 * （键位表归员工模块维护）⇒ 这里不新增 i18n 键，也不硬编码中文。lead 接线时从
 * `tEmployee(...)` 传进来即可（新键需在 texts.ts 的 ZH/EN 成对补，见交接说明）。
 *
 * 接线示例（SessionPane 头部）：
 *   <EmployeeSessionExportButton
 *     detail={detail}
 *     approvals={approvals}
 *     artifacts={artifacts}
 *     employee={{ name: employeeName, persona: personaText }}
 *     label={tEmployee('employee.export.markdown')}
 *     jsonLabel={tEmployee('employee.export.json')}
 *   />
 * 不传 `jsonLabel` 时只渲染一个 Markdown 按钮（最小接线）。
 *
 * 无 hooks：导出是同步的（Blob + anchor），不需要 busy 态——省掉一个永远不会
 * 被看见的 loading，也让自检可以直接调用组件函数断言接线。
 */
import React from 'react';
import { Download } from 'lucide-react';
import { Button } from '../ui';
import {
  downloadEmployeeSessionExport,
  type EmployeeSessionExportApproval,
  type EmployeeSessionExportArtifact,
  type EmployeeSessionExportDetail,
  type EmployeeSessionExportFormat,
  type EmployeeSessionExportOptions,
} from './employee-session-export';

export interface EmployeeSessionExportButtonProps {
  detail: EmployeeSessionExportDetail | null | undefined;
  /** 审批行（`PendingApprovalView[]` 可直接传入）；缺省取 detail.approvals。 */
  approvals?: readonly EmployeeSessionExportApproval[] | null;
  /** 产物行（`EmployeeArtifactView[]` 可直接传入）；缺省取 detail.artifacts。 */
  artifacts?: readonly EmployeeSessionExportArtifact[] | null;
  /** 员工显示名与（可选）人设原文——人设只用于正文抹除，永不导出。 */
  employee?: { name?: string | null; persona?: string | null } | null;
  /** Markdown 按钮文案（调用方用 tEmployee 传入）。 */
  label: string;
  /** 可选的 JSON 按钮文案；不传则只渲染 Markdown 一个按钮。 */
  jsonLabel?: string;
  /** 导出失败（renderer 无 DOM 下载能力）时的提示回调；不传则静默。 */
  onFailure?: (format: EmployeeSessionExportFormat) => void;
  /** 成功回调（拿到实际文件名，便于 toast）。 */
  onExported?: (result: { ok: boolean; filename: string; format: EmployeeSessionExportFormat }) => void;
  className?: string;
  /** 透传给纯函数（默认脱敏；不要在 UI 层传 redact:false）。 */
  options?: EmployeeSessionExportOptions;
}

/**
 * 导出按钮。`detail` 为空（会话尚未加载）时禁用，避免导出空壳。
 * 审批/产物由调用方给——它们不在 `SessionDetailView` 里，来自另外两个桥。
 */
export function EmployeeSessionExportButton({
  detail,
  approvals,
  artifacts,
  employee,
  label,
  jsonLabel,
  onFailure,
  onExported,
  className,
  options,
}: EmployeeSessionExportButtonProps): React.JSX.Element {
  const disabled = !detail || !detail.session || detail.session.id === '';

  const run = (format: EmployeeSessionExportFormat): void => {
    if (disabled || !detail) return;
    const merged: EmployeeSessionExportDetail = {
      ...detail,
      employee: employee ?? detail.employee ?? null,
      approvals: (approvals ?? detail.approvals ?? []) as EmployeeSessionExportApproval[],
      artifacts: (artifacts ?? detail.artifacts ?? []) as EmployeeSessionExportArtifact[],
    };
    const result = downloadEmployeeSessionExport(merged, format, options);
    onExported?.(result);
    if (!result.ok) onFailure?.(format);
  };

  return (
    <span className={className ? `inline-flex items-center gap-1 ${className}` : 'inline-flex items-center gap-1'}>
      <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={() => run('markdown')}>
        <Download aria-hidden="true" />
        {label}
      </Button>
      {jsonLabel ? (
        <Button type="button" variant="ghost" size="xs" disabled={disabled} onClick={() => run('json')}>
          <Download aria-hidden="true" />
          {jsonLabel}
        </Button>
      ) : null}
    </span>
  );
}

export default EmployeeSessionExportButton;
