/**
 * 3-pane layout shell: header, responsive grid, drawers, and status banners.
 * The rail/inspector/center nodes are passed in already-rendered so this
 * component owns only layout and visibility concerns.
 */
import { Alert, Button, Card, Drawer, Space } from 'antd';
import { MenuFoldOutlined, MenuUnfoldOutlined, MenuOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';

export interface WorkbenchShellProps {
  isMobile: boolean;
  railOpen: boolean;
  inspectorOpen: boolean;
  rail: React.ReactNode;
  center: React.ReactNode;
  inspector: React.ReactNode;
  error: string | null;
  fallback: boolean;
  onOpenRail: () => void;
  onCloseRail: () => void;
  onToggleInspector: () => void;
  onCloseInspector: () => void;
}

export default function WorkbenchShell({
  isMobile, railOpen, inspectorOpen, rail, center, inspector,
  error, fallback,
  onOpenRail, onCloseRail, onToggleInspector, onCloseInspector,
}: WorkbenchShellProps) {
  const { t } = useTranslation();
  // 210px = 全局顶栏 + PageHeader + 内容区上下留白 + 底部旧版入口折叠条。
  // 每条横幅（error/fallback）再占约 60px（含 12px 下边距），从 grid 高度里扣掉，
  // 保证会话态出现降级横幅后发送按钮仍在 900px 视口内。
  const bannerOffset = (error ? 60 : 0) + (fallback ? 60 : 0);
  const gridHeight = `calc(100vh - ${210 + bannerOffset}px)`;

  return (
    <>
      <PageHeader
        title={t('workbench.page.title')}
        description={t('workbench.page.desc')}
        extra={
          <Space wrap>
            {isMobile ? (
              <Button
                icon={<MenuOutlined aria-hidden />}
                onClick={onOpenRail}
                data-testid="workbench-rail-toggle"
              >
                {t('workbench.layout.sessions')}
              </Button>
            ) : null}
            <Button
              icon={inspectorOpen ? <MenuFoldOutlined aria-hidden /> : <MenuUnfoldOutlined aria-hidden />}
              onClick={onToggleInspector}
              data-testid="workbench-inspector-toggle"
            >
              {t('workbench.layout.inspector')}
            </Button>
          </Space>
        }
      />

      {error ? (
        <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} closable />
      ) : null}
      {fallback ? (
        <Alert
          type="warning"
          showIcon
          title={t('workbench.stream.fallback')}
          style={{ marginBottom: 12 }}
          closable
        />
      ) : null}

      <div
        data-testid="workbench-shell"
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile
            ? '1fr'
            : inspectorOpen
              ? '248px minmax(0, 1fr) 272px'
              : '248px minmax(0, 1fr)',
          gap: 12,
          alignItems: 'stretch',
          // 移动端仍是单栏 + Drawer 形态：沿用原 minHeight，不施加桌面限高。
          ...(isMobile
            ? { minHeight: 560 }
            : { height: gridHeight, minHeight: 360 }),
        }}
      >
        {!isMobile ? (
          <Card
            size="small"
            styles={{ body: { height: '100%', padding: 8, minHeight: 0, overflow: 'auto' } }}
          >
            {rail}
          </Card>
        ) : null}
        <Card
          size="small"
          // grid item 只 stretch 外层盒子；body 的百分比高度在 auto 高度的
          // Card 上不生效，必须让 Card 自身成为定高 flex 容器，内部才能滚动。
          style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}
          styles={{
            body: {
              flex: '1 1 auto',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              overflow: 'hidden',
            },
          }}
        >
          {center}
        </Card>
        {!isMobile && inspectorOpen ? (
          <Card
            size="small"
            styles={{ body: { height: '100%', padding: 8, minHeight: 0, overflow: 'auto' } }}
          >
            {inspector}
          </Card>
        ) : null}
      </div>

      {isMobile ? (
        <Drawer
          open={railOpen}
          onClose={onCloseRail}
          title={t('workbench.layout.sessions')}
          width="86vw"
          destroyOnHidden
        >
          {rail}
        </Drawer>
      ) : null}
      {isMobile && inspectorOpen ? (
        <Drawer
          open={inspectorOpen}
          onClose={onCloseInspector}
          title={t('workbench.layout.inspector')}
          width="92vw"
          destroyOnHidden
        >
          {inspector}
        </Drawer>
      ) : null}
    </>
  );
}
