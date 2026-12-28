import { Alert } from "antd";
import { useTranslation } from "react-i18next";

/**
 * W17-1 统一职责分离（SoD）与自批拦截：审批详情固定提示小组件（仅新增文件）。
 *
 * 纯展示提示，不替代后端拦截——最终由 admin-api 的 assertDistinctApprover 收口。
 */
export function SelfApprovalNotice() {
  const { t } = useTranslation();
  return (
    <Alert
      type="warning"
      showIcon
      title={t("approvalCenter.sod.selfApprovalHint")}
      data-testid="sod-self-approval-notice"
    />
  );
}

export default SelfApprovalNotice;
