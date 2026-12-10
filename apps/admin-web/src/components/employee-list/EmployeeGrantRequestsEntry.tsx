import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { AuditOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { fetchGrantRequestSummary } from '../../api/employeeGrantRequests';
import EmployeeGrantRequestsDrawer from './EmployeeGrantRequestsDrawer';
import '../../i18n';

/**
 * 员工列表页页头「授权申请 (N)」入口（R347 §2.2 B-2）。
 *
 * 自包含角标查询 + 抽屉打开状态，避免 EmployeeListPage 主函数继续膨胀：
 * summary 失败静默回落 0（角标是增强信息，不弹错、不阻塞员工列表）；
 * 审批成功后由抽屉 onChanged 刷新角标。
 */
export default function EmployeeGrantRequestsEntry() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(0);
  const seqRef = useRef(0);

  const refreshSummary = useCallback(() => {
    const seq = ++seqRef.current;
    void fetchGrantRequestSummary()
      .then((summary) => {
        if (seq !== seqRef.current) return;
        const next = summary.pending ?? 0;
        setPending((prev) => (prev === next ? prev : next));
      })
      .catch(() => {
        if (seq !== seqRef.current) return;
        setPending((prev) => (prev === 0 ? prev : 0));
      });
  }, []);

  useEffect(() => {
    refreshSummary();
    return () => {
      seqRef.current += 1;
    };
  }, [refreshSummary]);

  return (
    <>
      <Button
        data-testid="employee-grant-requests-trigger"
        icon={<AuditOutlined aria-hidden />}
        onClick={() => setOpen(true)}
      >
        {t('empList.grantRequests.trigger')} ({pending})
      </Button>
      <EmployeeGrantRequestsDrawer
        open={open}
        onClose={() => setOpen(false)}
        onChanged={refreshSummary}
      />
    </>
  );
}
