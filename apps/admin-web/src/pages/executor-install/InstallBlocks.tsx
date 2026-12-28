/** 安装向导专属展示组件。 */
import { Button, theme, Typography } from 'antd';
import { CopyOutlined, InfoCircleOutlined } from '@ant-design/icons';
import type { ExecutorPackage } from '../../api/executor-packages';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { copyText } from '../../utils/clipboard';

const { Text } = Typography;

export function PackageSummary({ pkg, platform, checksum }: {
  pkg: ExecutorPackage; platform: string; checksum?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <dl className="install-summary">
      <div><dt>{t('install.package')}</dt><dd>{pkg.name}</dd></div>
      <div><dt>{t('install.version')}</dt><dd>{pkg.version}</dd></div>
      <div><dt>{t('install.platformCol')}</dt><dd>{platform}</dd></div>
      {checksum && pkg.checksum && (
        <div><dt>{t('install.sha256')}</dt><dd><Text code copyable>{pkg.checksum}</Text></dd></div>
      )}
    </dl>
  );
}

export function CodeBlock({ code, label }: { code: string; label: string }) {
  const { t } = useTranslation();
  return (
    <div className="install-code">
      <div className="install-code-tools">
        <strong>{label}</strong>
        <Button
          type="text"
          icon={<CopyOutlined />}
          // UX-04（本轮体验审查）：此前 `.then(() => message.success(...))`
          // **没有 rejection handler**——剪贴板被拒时点了没反应也无报错，
          // 用户以为命令已复制。改用统一封装按真实结果反馈。
          onClick={async () => {
            const ok = await copyText(code);
            if (ok) {
              message.success(t('install.copiedLabel', { label }));
            } else {
              message.error(t('install.copyFail'));
            }
          }}
          aria-label={t('install.copyLabel', { label })}
        >{t('install.copy')}</Button>
      </div>
      <code>{code}</code>
    </div>
  );
}

export function ReqRow({ label, note }: { label: string; note?: string }) {
  // F-15（DEEP_REVIEW 0ef3bbe）：主色图标走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  return (
    <li className="install-requirement">
      <InfoCircleOutlined style={{ color: token.colorPrimary, marginTop: 3 }} />
      <Text strong>{label}</Text>
      {note && <Text type="secondary">{note}</Text>}
    </li>
  );
}
