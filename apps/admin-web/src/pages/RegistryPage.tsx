import { useRef, useState } from 'react';
import { Tabs, Table, Button, Upload, Form, Input, Modal, Space, Typography, Tag, Empty, Tooltip, Card, Pagination, Alert } from 'antd';
import { message } from '../utils/toast';
import {
  UploadOutlined, ReloadOutlined, CodeOutlined, InboxOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { registryApi } from '../api/registry';
import { showApiError } from '../utils/error';
import { normFileList } from '../utils/upload';
// 2026-10-23：安装命令基址不能直接用 window.location.origin——开发模式
// （前端 :5176 / 反代 :8088）与前后端分离部署下它会指向没有 /pypi 的主机。
// 推导顺序与理由见 utils/registry-base.ts 头注。
import { registryBaseUrl } from '../utils/registry-base';
import { useIsMobile } from '../hooks/useIsMobile';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
// UI-08：首屏数据未达时以 Skeleton 替代空白（ApplicationListPage 同款纪律）
import PageSkeleton from '../components/PageSkeleton';
// A7：上传面已收敛为 ADMIN（后端 @Roles(ADMIN)）——前端同步隐藏入口，避免普通
// 用户点一个必然 403 的按钮（与 AppDeploymentPage 的 admin-only 操作同款处理）。
import { useAuthStore } from '../store/auth';
// UI-16：toast-only 页补齐页内错误态标准块（错误块 + 重试，对齐 TaskTemplatesPage 形态）
import StateError from '../components/StateError';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import '../styles/resource-pages-v5.css';

const { Text, Paragraph } = Typography;

/**
 * 复制按钮：antd Typography.copyable 的图标是 icon-only，裸放在卡片右上角时
 * 既没有视觉落点、也没有稳定的可访问名。这里复用它内建的复制行为，但把入口
 * 外提成一个真的按钮（文本可见 = 可访问名）。
 */
function TriggerCopy({ text, label }: { text: string; label: string }) {
  return (
    <Text copyable={{ text, tooltips: [label, label] }} style={{ fontSize: 12 }}>
      <span className="cx-res-hint">{label}</span>
    </Text>
  );
}

/** 移动卡片列表每页条数（查询、切片、分页器共用，禁止各处再写 20）。 */
const REGISTRY_PAGE_SIZE = 20;

/**
 * R254：移动端页码越界自愈（对齐 TaskDetailPage 的 execPage 钳制先例）。
 *
 * 数据刷新后列表可能变短（上游包被删除 / 切 Tab 后重新拉取 / 上传后列表收缩）；
 * 此时 `page` 可能越过末页。旧实现直接 `slice((page-1)*20, page*20)` ⇒ 空数组，
 * 而分页器只在 `total > 20` 时渲染 ⇒ 用户看到「空白卡片区 + 分页器消失」，
 * 被谎报成空态。修法用渲染期 setState（React 官方「props 变化时调整 state」形态）：
 * 本轮立即以钳后的页码渲染，不留一次空列表提交；钳位只严格变小，有限步收敛。
 *
 * 钳位提示必须可见（同 exec-page-clamp 的「不能无声跳页」纪律）：`total` 变化后
 * 旧提示自动清除，用户主动切页也清除，避免提示与当前数据不一致。
 */
function useMobilePage(total: number) {
  const [page, setPage] = useState(1);
  const [clampedFrom, setClampedFrom] = useState<{ from: number; total: number; page: number } | null>(null);
  const maxPage = Math.max(1, Math.ceil(total / REGISTRY_PAGE_SIZE));
  if (page > maxPage) {
    if (total > 0) setClampedFrom({ from: page, total, page: maxPage });
    setPage(maxPage);
  } else if (clampedFrom && clampedFrom.total !== total) {
    setClampedFrom(null);
  }
  return {
    page: Math.min(page, maxPage),
    setPage: (next: number) => {
      setClampedFrom(null);
      setPage(next);
    },
    clampedFrom,
  };
}

function MobilePageClampAlert({
  testId, from, total, page,
}: { testId: string; from: number; total: number; page: number }) {
  const { t } = useTranslation();
  return (
    <Alert
      data-testid={testId}
      type="warning"
      showIcon
      style={{ marginBottom: 8 }}
      title={t('registry.pageClamped', { from, total, page })}
    />
  );
}

// ─── PyPI tab ────────────────────────────────────────────────────────────────
function PypiTab({ uploadOpen, setUploadOpen }: { uploadOpen: boolean; setUploadOpen: (v: boolean) => void }) {
  const { t } = useTranslation();
  // MOBILE-CARD-01：≤768px 改渲染卡片列表（桌面保留原 Table）。
  const isMobile = useIsMobile();
  // 仓库命令基址（不带尾斜杠；空串 = 同源）
  const registryBase = registryBaseUrl();
  const [form] = Form.useForm();
  const [uploading, setUploading] = useState(false);
  // R254：同步锁必须早于 setUploading(true) 生效——state 更新要等本轮渲染，
  // 首传在途时再次回车/提交会再进 handleUpload（按钮 loading 挡不住表单 onFinish），
  // 导致同一文件双发、服务端重复包。ref 在同一事件循环内即可见。
  const uploadLockRef = useRef(false);

  // F-16（DEEP_REVIEW 0ef3bbe）：ahooks useRequest → TanStack Query useQuery（主栈统一）。
  const { data: packages = [], isLoading: loading, error, refetch: refresh } = useQuery({
    queryKey: ['registry', 'pypi'],
    queryFn: ({ signal }) => registryApi.listPypiPackages(signal),
  });
  const { page: mobilePage, setPage: setMobilePage, clampedFrom } = useMobilePage(packages.length);
  const mobilePageItems = packages.slice(
    (mobilePage - 1) * REGISTRY_PAGE_SIZE,
    mobilePage * REGISTRY_PAGE_SIZE,
  );

  // R254：取消/关闭必须清空表单（含文件列表）——旧实现只在成功路径 resetFields，
  // 用户取消后重开会带着上一次的包名/版本/文件，极易误传旧包。
  const closeUploadModal = () => {
    setUploadOpen(false);
    form.resetFields();
  };

  const handleUpload = async (values: { name: string; version: string; file?: { originFileObj?: File }[] }) => {
    // normFileList 已将字段值收敛为 UploadFile[]（见 utils/upload.ts）。
    if (uploadLockRef.current) return;
    const fileObj: File | undefined = values.file?.[0]?.originFileObj;
    if (!fileObj) { message.error(t('registry.upload.chooseFile')); return; }
    uploadLockRef.current = true;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('name', values.name);
      fd.append('version', values.version);
      fd.append('content', fileObj, fileObj.name);
      await registryApi.uploadPypiPackage(fd);
      message.success(t('registry.upload.success'));
      closeUploadModal();
      refresh();
    } catch (err: unknown) {
      showApiError(err, t('registry.upload.fail'));
    } finally {
      uploadLockRef.current = false;
      setUploading(false);
    }
  };

  const columns = [
    { title: t('registry.col.name'), dataIndex: 'name', key: 'name', render: (n: string) => <Text code>{n}</Text> },
    {
      title: t('registry.col.install'), key: 'install', width: 300,
      render: (_: unknown, record: { name: string }) => (
        // UI-09 图标按钮 a11y：Typography copyable 的复制按钮是 icon-only——
        // 显式 tooltips 兼作可访问名（antd 以 tooltip 文本注入 aria-label，
        // 缺省回落 antd 内建 locale 不随页面语言保证一致）。
        <Text copyable={{ text: `pip install ${record.name} --index-url ${registryBase}/pypi/simple/`, tooltips: [t('registry.copyCommand'), t('registry.copied')] }}>
          {/* UI 打磨：安装命令不可收缩的 code 文本——窄列内断行防溢出 */}
          <code style={{ wordBreak: 'break-all' }}>pip install {record.name}</code>
        </Text>
      ),
    },
  ];

  return (
    <div>
      {/* 全站唯一的「绿底卡」在这里。V5 的绿色只用于主按钮 / 选中态 / 正向 delta，
          一整块 colorSuccessBg 会让「配置说明」看起来像「成功结果」。改为中性底
          + 一行说明 + 一个复制按钮（复制入口从 Typography 的裸图标外提到按钮上，
          可访问名与视觉落点一起对齐）。 */}
      <section className="cx-res-cmd" data-testid="registry-pypi-cmd">
        <div className="cx-res-cmd-head">
          <h3 className="cx-res-cmd-title">{t('registry.pypiHint')}</h3>
          <TriggerCopy text={`pip config set global.index-url ${registryBase}/pypi/simple/`} label={t('resPg.registry.copy')} />
        </div>
        <div className="cx-res-cmd-row">
          <code className="cx-res-cmd-code">{`pip config set global.index-url ${registryBase}/pypi/simple/`}</code>
        </div>
        {/* B-1：/pypi/ 反代路由已补齐，但 registry-pypi 索引面 S9 起要求
            Basic 认证——命令可用性依赖部署下发的凭据，必须随命令说明。 */}
        <p className="cx-res-cmd-note">{t('registry.pypiCredHint')}</p>
      </section>

      {/* UI-16：请求失败渲染 StateError 标准错误块（此前 api 层吞错，失败静默
          表现为「暂无 PyPI 包」空态——失败与空态语义分离） */}
      {error && (
        <StateError
          error={error}
          onRetry={refresh}
          title={t('registry.pypiErrorTitle')}
          style={{ marginBottom: 16 }}
        />
      )}
      {/* UI-08：首屏骨架屏——此前首拉期间空态/表格两条件块都不渲染，Tab 内容一片空白 */}
      {loading && !error && packages.length === 0 && <PageSkeleton variant="table" />}
      {!loading && !error && packages.length === 0 && (
        <Empty description={t('registry.pypiEmpty')} />
      )}
      {!loading && !error && packages.length > 0 && (
        isMobile ? (
          // MOBILE-CARD-01：≤768px 结构级降级——桌面 Table 的 460px 横向滚动
          // 在 390 下体验割裂；卡片只保留包名与安装命令（复制 payload 与桌面
          // 列一致，仍含 index-url），每包一张 Card。
          <div data-testid="registry-pypi-mobile-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {clampedFrom && (
              <MobilePageClampAlert testId="registry-pypi-page-clamped" {...clampedFrom} />
            )}
            {mobilePageItems.map((name) => (
              <Card key={name} size="small">
                <Text code>{name}</Text>
                <div style={{ marginTop: 6 }}>
                  <Text
                    copyable={{
                      text: `pip install ${name} --index-url ${registryBase}/pypi/simple/`,
                      tooltips: [t('registry.copyCommand'), t('registry.copied')],
                    }}
                  >
                    <code style={{ wordBreak: 'break-all' }}>pip install {name}</code>
                  </Text>
                </div>
              </Card>
            ))}
            {packages.length > REGISTRY_PAGE_SIZE ? (
              <Pagination size="small" current={mobilePage} pageSize={REGISTRY_PAGE_SIZE} total={packages.length} showSizeChanger={false} onChange={setMobilePage} />
            ) : null}
          </div>
        ) : (
          <Table
            dataSource={packages.map(name => ({ name }))}
            columns={columns}
            rowKey="name"
            size="small"
            scroll={{ x: 460 }}
            pagination={{ pageSize: REGISTRY_PAGE_SIZE }}
          />
        )
      )}

      <Modal
        title={t('registry.pypiUploadTitle')}
        open={uploadOpen}
        onCancel={closeUploadModal}
        footer={null}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={handleUpload}>
          <Form.Item name="name" label={t('registry.field.name')} rules={[{ required: true, message: t('registry.field.nameRequired') }]}>
            <Input placeholder={t('registry.field.name.placeholder')} />
          </Form.Item>
          <Form.Item name="version" label={t('registry.field.version')} rules={[{ required: true, message: t('registry.field.versionRequired') }]}>
            <Input placeholder={t('registry.field.version.placeholder')} />
          </Form.Item>
          <Form.Item
            name="file"
            label={t('registry.field.file')}
            rules={[{ required: true, message: t('registry.field.fileRequired') }]}
            valuePropName="fileList"
            getValueFromEvent={normFileList}
          >
            {/* B-8：accept 与后端白名单（registry.controller ALLOWED_PYPI_EXTS：
                .whl/.tar.gz/.zip）对齐——此前漏 .zip 且 .gz 覆盖面过宽 */}
            <Upload
              beforeUpload={() => false}
              maxCount={1}
              accept=".whl,.tar.gz,.zip"
            >
              <Button icon={<InboxOutlined aria-hidden />}>{t('registry.chooseFile')}</Button>
            </Upload>
          </Form.Item>
          <Form.Item style={{ marginBottom: 0, textAlign: 'right' }}>
            <Space>
              <Button onClick={closeUploadModal}>{t('registry.cancel')}</Button>
              <Button type="primary" htmlType="submit" loading={uploading}>{t('registry.uploadBtn')}</Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

// ─── NPM tab ─────────────────────────────────────────────────────────────────
function NpmTab({ publishOpen, setPublishOpen }: { publishOpen: boolean; setPublishOpen: (v: boolean) => void }) {
  // 同 PypiTab：仓库命令基址走推导（见 utils/registry-base.ts）
  const registryBase = registryBaseUrl();
  const { t } = useTranslation();
  // MOBILE-CARD-01：≤768px 改渲染卡片列表（桌面保留原 Table）。
  const isMobile = useIsMobile();
  // F-16（DEEP_REVIEW 0ef3bbe）：ahooks useRequest → TanStack Query useQuery（主栈统一）。
  const { data: packages = [], isLoading: loading, error, refetch: refresh } = useQuery({
    queryKey: ['registry', 'npm'],
    queryFn: ({ signal }) => registryApi.listNpmPackages(signal),
  });
  const { page: mobilePage, setPage: setMobilePage, clampedFrom } = useMobilePage(packages.length);
  const mobilePageItems = packages.slice(
    (mobilePage - 1) * REGISTRY_PAGE_SIZE,
    mobilePage * REGISTRY_PAGE_SIZE,
  );

  const columns = [
    { title: t('registry.col.name'), dataIndex: 'name', key: 'name', render: (n: string) => <Text code>{n}</Text> },
    {
      // UI-09 第三轮：最新版本/描述是次要列——窄屏（≤768px）由媒体查询隐藏
      // （onHeaderCell/onCell 双端挂类，对齐 AppDeploymentPage 既有模式；断点与
      // index.css ui09 媒体查询同值）。包名/安装命令（复制入口）保留。
      title: t('registry.col.latest'), dataIndex: 'latest', key: 'latest', width: 100,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => v ? <Tag color="blue">{v}</Tag> : <Text type="secondary">—</Text>,
    },
    {
      title: t('registry.col.desc'), dataIndex: 'description', key: 'description',
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      // UI 打磨：npm 包描述常为长句——单行 ellipsis，tooltip 看全文
      ellipsis: { showTitle: false },
      render: (d: string) => d
        ? <Text style={{ display: 'block' }} ellipsis={{ tooltip: d }}>{d}</Text>
        : '—',
    },
    {
      title: t('registry.col.install'), key: 'install', width: 300,
      render: (_: unknown, row: { name: string }) => (
        // UI-09 图标按钮 a11y：显式 tooltips 兼作复制按钮可访问名（同 PyPI 列）
        <Text copyable={{ text: `npm install ${row.name}`, tooltips: [t('registry.copyCommand'), t('registry.copied')] }}>
          {/* UI 打磨：安装命令不可收缩的 code 文本——窄列内断行防溢出 */}
          <code style={{ wordBreak: 'break-all' }}>npm install {row.name}</code>
        </Text>
      ),
    },
  ];

  return (
    <div>
      {/* 同 PyPI Tab：中性底 + 一行说明 + 复制按钮，不再用主色大色块。 */}
      <section className="cx-res-cmd" data-testid="registry-npm-cmd">
        <div className="cx-res-cmd-head">
          <h3 className="cx-res-cmd-title">{t('registry.npmHint')}</h3>
          <TriggerCopy text={`npm config set registry ${registryBase}/npm/`} label={t('resPg.registry.copy')} />
        </div>
        <div className="cx-res-cmd-row">
          <code className="cx-res-cmd-code">{`npm config set registry ${registryBase}/npm/`}</code>
        </div>
        {/* B-1：/npm/ 反代路由已补齐；registry-npm 对所有包要求 $authenticated
            （config.yaml），登录/安装都依赖部署下发的账号，必须随命令说明。 */}
        <p className="cx-res-cmd-note">{t('registry.npmCredHint')}</p>
      </section>

      {/* UI-16：npm Tab 同 PyPI——请求失败渲染 StateError 标准错误块 */}
      {error && (
        <StateError
          error={error}
          onRetry={refresh}
          title={t('registry.npmErrorTitle')}
          style={{ marginBottom: 16 }}
        />
      )}
      {/* UI-08：首屏骨架屏——此前首拉期间空态/表格两条件块都不渲染，Tab 内容一片空白 */}
      {loading && !error && packages.length === 0 && <PageSkeleton variant="table" />}
      {!loading && !error && packages.length === 0 && (
        <Empty description={t('registry.npmEmpty')} />
      )}
      {!loading && !error && packages.length > 0 && (
        isMobile ? (
          // MOBILE-CARD-01：同 PyPI——窄屏用卡片替代 720px 表格；name + latest
          // 为一行，description 空则整行省略，安装命令保留复制。
          <div data-testid="registry-npm-mobile-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {clampedFrom && (
              <MobilePageClampAlert testId="registry-npm-page-clamped" {...clampedFrom} />
            )}
            {mobilePageItems.map((pkg) => (
              <Card key={pkg.name} size="small">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <Text code style={{ minWidth: 0, wordBreak: 'break-all' }}>{pkg.name}</Text>
                  {pkg.latest && <Tag color="blue" style={{ marginInlineEnd: 0 }}>{pkg.latest}</Tag>}
                </div>
                {pkg.description && (
                  <div
                    style={{
                      marginTop: 4,
                      fontSize: 12,
                      color: 'var(--chart-axis-text)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={pkg.description}
                  >
                    {pkg.description}
                  </div>
                )}
                <div style={{ marginTop: 6 }}>
                  <Text
                    copyable={{
                      text: `npm install ${pkg.name}`,
                      tooltips: [t('registry.copyCommand'), t('registry.copied')],
                    }}
                  >
                    <code style={{ wordBreak: 'break-all' }}>npm install {pkg.name}</code>
                  </Text>
                </div>
              </Card>
            ))}
            {packages.length > REGISTRY_PAGE_SIZE ? (
              <Pagination size="small" current={mobilePage} pageSize={REGISTRY_PAGE_SIZE} total={packages.length} showSizeChanger={false} onChange={setMobilePage} />
            ) : null}
          </div>
        ) : (
          <Table
            dataSource={packages}
            columns={columns}
            rowKey="name"
            size="small"
            scroll={{ x: 720 }}
            pagination={{ pageSize: REGISTRY_PAGE_SIZE }}
          />
        )
      )}

      <Modal
        title={t('registry.npmPublishTitle')}
        open={publishOpen}
        onCancel={() => setPublishOpen(false)}
        footer={<Button type="primary" onClick={() => setPublishOpen(false)}>{t('registry.npmGotIt')}</Button>}
        destroyOnHidden
      >
        <Paragraph>{t('registry.npmPublishDesc')}</Paragraph>
        <Paragraph>
          <Text strong>{t('registry.npmStep1')}</Text>
          <br />
          <Text copyable={{ tooltips: [t('registry.copyCommand'), t('registry.copied')] }} code>
            {`npm config set registry ${registryBase}/npm/`}
          </Text>
        </Paragraph>
        <Paragraph>
          <Text strong>{t('registry.npmStep2')}</Text>
          <br />
          <Text copyable={{ tooltips: [t('registry.copyCommand'), t('registry.copied')] }} code>npm login</Text>
        </Paragraph>
        <Paragraph>
          <Text strong>{t('registry.npmStep3')}</Text>
          <br />
          <Text copyable={{ tooltips: [t('registry.copyCommand'), t('registry.copied')] }} code>npm publish</Text>
        </Paragraph>
      </Modal>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────
export default function RegistryPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [activeTab, setActiveTab] = useState<'pypi' | 'npm'>('pypi');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  return (
    <div className="cx-page cx-list-page cx-res-page">
      {/* UI-03/UI-08：页头标准化，操作按钮与主 CTA 统一收进 PageHeader.extra 右侧 */}
      <PageHeader
        title={t('registry.title')}
        description={t('registry.description')}
        extra={
          <>
            <Button
              icon={<ReloadOutlined aria-hidden />}
              onClick={() => void qc.invalidateQueries({ queryKey: ['registry', activeTab] })}
            >
              {t('registry.refresh')}
            </Button>
            {activeTab === 'pypi' ? (
              isAdmin ? (
                <Button type="primary" icon={<UploadOutlined aria-hidden />} onClick={() => setUploadOpen(true)}>
                  {t('registry.upload')}
                </Button>
              ) : (
                <Tooltip title={t('registry.upload.adminOnly')}>
                  <Button icon={<UploadOutlined aria-hidden />} disabled>
                    {t('registry.upload')}
                  </Button>
                </Tooltip>
              )
            ) : (
              <Button type="primary" icon={<CodeOutlined aria-hidden />} onClick={() => setPublishOpen(true)}>
                {t('registry.publish')}
              </Button>
            )}
          </>
        }
      />
      <Tabs
        className="cx-res-tabs"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as 'pypi' | 'npm')}
        items={[
          { key: 'pypi', label: t('registry.tab.pypi'), children: <PypiTab uploadOpen={uploadOpen} setUploadOpen={setUploadOpen} /> },
          { key: 'npm', label: t('registry.tab.npm'), children: <NpmTab publishOpen={publishOpen} setPublishOpen={setPublishOpen} /> },
        ]}
      />
    </div>
  );
}
