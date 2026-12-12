/**
 * R383：任务详情加载失败视图（404 空态 / 403 无权限 / 5xx 可重试）。
 *
 * 从 TaskDetailPage 外提：三个分支共 25 行，留在页面主函数里会把
 * functionLines 顶过 1012 的棘轮；本组件只做错误分流与出口，不取数。
 */
import { Button, Empty, Result, Space } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { getErrMsg, isNotFoundError } from '../../utils/error';

export function TaskLoadErrorView({ error, onBack, onRetry }: {
  error: unknown;
  onBack: () => void;
  onRetry: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (isNotFoundError(error)) {
    return (
      <Empty description={t('taskDetail.notFound')} style={{ padding: 80 }}>
        <Button onClick={onBack}>{t('taskDetail.backToList')}</Button>
      </Empty>
    );
  }
  const status = (error as { __status?: number; response?: { status?: number } })?.__status
    ?? (error as { response?: { status?: number } })?.response?.status;
  if (status === 403) {
    return (
      <Result
        status="403"
        title={t('taskDetail.forbiddenTitle')}
        subTitle={t('taskDetail.forbiddenDesc')}
        extra={<Button onClick={onBack}>{t('taskDetail.backToList')}</Button>}
      />
    );
  }
  return (
    <Result
      status="error"
      title={t('taskDetail.loadErrorTitle')}
      subTitle={getErrMsg(error, t('taskDetail.loadErrorDesc'))}
      extra={
        <Space>
          <Button onClick={onBack}>{t('taskDetail.backToList')}</Button>
          <Button type="primary" icon={<ReloadOutlined />} onClick={onRetry}>{t('taskDetail.retry')}</Button>
        </Space>
      }
    />
  );
}
