/**
 * 安装向导的**命令块与要求行**两个叶子组件 —— 从 `ExecutorInstallWizardPage` 外提。
 *
 * 为什么单独成文件：`ExecutorInstallWizardPage` 的非注释行在
 * `scripts/source-size-baseline.json` 里是**逐文件棘轮**（上限 845，只减不增），
 * 本轮实测 858 已越线。`CodeBlock` / `ReqRow` 是全文件里唯一与页面状态
 * **零耦合**的两个展示组件（只吃 props；`CodeBlock` 的复制动作走统一
 * `copyText` 封装），把它们连同私有样式常量搬出去是纯搬移。
 *
 * 纯搬移：`CODE_BLOCK_STYLE` 的每个视觉值、`Tooltip`/`Button` 的
 * `aria-label` 与 `t()` key、`copyText` 的成败分支（成功给 label 级提示、
 * 失败给 copyFail）、`ReqRow` 的 antd token 取色与 12px 备注字号逐字保留。
 */
import { Button, Tooltip, theme, Typography } from 'antd';
import { CopyOutlined, InfoCircleOutlined } from '@ant-design/icons';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { copyText } from '../../utils/clipboard';

const { Text } = Typography;

const CODE_BLOCK_STYLE: CSSProperties = {
  background: '#1d1e27',
  borderRadius: 6,
  padding: '12px 16px',
  position: 'relative',
  fontFamily: 'monospace',
  fontSize: 13,
  color: '#e8e8e8',
  wordBreak: 'break-all',
  lineHeight: 1.6,
};

export function CodeBlock({ code, label }: { code: string; label: string }) {
  const { t } = useTranslation();
  return (
    <div style={CODE_BLOCK_STYLE}>
      <span style={{ whiteSpace: 'pre-wrap' }}>{code}</span>
      <Tooltip title={t('install.copy')}>
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          style={{ position: 'absolute', top: 6, right: 6, color: '#aaa' }}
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
        />
      </Tooltip>
    </div>
  );
}

export function ReqRow({ label, note }: { label: string; note?: string }) {
  // F-15（DEEP_REVIEW 0ef3bbe）：主色图标走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
      <InfoCircleOutlined style={{ color: token.colorPrimary, marginTop: 3 }} />
      <div>
        <Text>{label}</Text>
        {note && <div><Text type="secondary" style={{ fontSize: 12 }}>{note}</Text></div>}
      </div>
    </div>
  );
}
