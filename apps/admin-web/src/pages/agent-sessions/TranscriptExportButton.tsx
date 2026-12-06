/**
 * Agent 会话详情「导出转录」按钮（从 AgentSessionsPage.tsx 外提）。
 *
 * ## 为什么外提
 *
 * 页面 nonCommentLines / functionLines 已顶到 size-caps 基线（1024 / 1025，实测
 * 1020 / 985），本轮要给「导出在途」补读屏播报，就地新增必然把页面推过顶。
 * 按钮 + 播报区是自包含的一小块（入参只有 loading / onExport），外提后页面只留
 * 一行调用（先例：`components/executions/ExecutionsBatchKillButton.tsx`、
 * `components/executor/BatchActionBar.tsx`）。
 *
 * ## 为什么播报区常驻 DOM
 *
 * 读屏器是在 live region 节点**出现时**建立监听的：条件渲染（loading 才挂载）
 * 在部分读屏器/浏览器组合上会漏播第一句——节点插入时文本已经在了，没有可观察的
 * 「文本变化」。所以常驻一个空的 `role="status"` + `aria-live="polite"`，只在
 * loading 时填入既有「加载中」文案、结束置空串；不刷屏由 React 对相同字符串不
 * 重写文本节点保证（反证：`__tests__/agent-sessions-export-announcement.test.tsx`
 * 断言 loading 期间无关 rerender 不换文本节点）。
 *
 * 文案复用**既有**键 `feedback.loading.ariaLabel`（与 A11Y-ASYNC-03/04 同一口径：
 * BatchActionBar / ExecutionsPage），不新增 i18n key。视觉隐藏样式与「常驻
 * live region」形态收敛到 `components/a11y/SrAnnouncement`（全仓唯一一份），
 * 本组件直接消费 `<SrAnnouncement>`，不再自带 style 常量。
 */
import { Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { SrAnnouncement } from '../../components/a11y/SrAnnouncement';

export interface TranscriptExportButtonProps {
  /** 导出请求在途：同时驱动按钮 loading 与读屏播报。 */
  loading: boolean;
  onExport: () => void;
}

export default function TranscriptExportButton({
  loading,
  onExport,
}: TranscriptExportButtonProps) {
  const { t } = useTranslation();
  return (
    <>
      <Button
        size="small"
        icon={<DownloadOutlined />}
        loading={loading}
        aria-busy={loading}
        onClick={onExport}
      >
        {t('agents.exportTranscript')}
      </Button>
      {/* A11Y-ASYNC：antd v6 的 loading 只转圈、不会重读按钮名；补一条礼貌播报
          通道（同 BatchActionBar / ExecutionsPage），文字取既有「加载中」键，
          与可见 loading 状态同源；结束清空。 */}
      <SrAnnouncement testId="agent-export-announcement">
        {loading ? t('feedback.loading.ariaLabel') : ''}
      </SrAnnouncement>
    </>
  );
}
