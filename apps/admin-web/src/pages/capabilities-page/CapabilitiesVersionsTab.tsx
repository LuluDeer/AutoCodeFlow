/**
 * R39：能力**版本页签**——历史版本、发布、撤下、回滚。
 *
 * ## 为什么这一页值得单独存在
 * 版本表在后端已经落库（内容指纹 + 发布人 + 撤下原因），但没有读面时它就是死数据：
 * 出问题只能整行改能力，用户既看不到「上一版是什么」，也无法把有问题的版本撤下来。
 * 本页签只做三件事：
 *   1. **读**历史版本（版本号 / 内容指纹 / 发布人 / 发布时间 / 状态）；
 *   2. **写**三条受控动作：发布当前内容为新版本、撤下某版、回滚到某版；
 *   3. 把写结果的失败**如实报出来**（409 版本冲突、403 非管理员、网络错），不静默。
 *
 * ## 写按钮为什么按角色隐藏
 * 与市场页签同一口径：`isAdminUser(useAuthStore(s=>s.user))`。前端隐藏不是权限，
 * 只是不给误点入口——真正的裁决在 admin-api 的 RolesGuard，403 仍会走到这里的错误提示。
 *
 * ## 「当前版本」的判定口径
 * 版本列表里没有 `current` 标记（后端冻结契约里没有该字段），所以「当前 = 能力行的
 * `version` 且未撤下」。用能力行而不是列表首行：列表默认按发布时间倒序，而回滚之后
 * 最新的发布记录并不是当前版本——按首行判会把状态列显示反。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Input, Modal, Select, Table, Typography } from 'antd';
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CAPABILITY_PAGE_SIZE, capabilitiesApi, type Capability } from '../../api/capabilities';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { Translate } from './options';
import { buildVersionColumns } from './versions-columns-r39';
import { versionsApi, type CapabilityVersion } from './versions-api-r39';

const { Text } = Typography;

/**
 * 从 reject 值里取 HTTP 状态。
 *
 * client 的响应拦截器 reject 的是**响应体本身**并挂数字 `__status`（`.response`
 * 已被剥掉），直接传 axios 原始 error 的调用方则只有 `.response.status`。两条都读，
 * 否则 409/403 的分流在真实运行时会永远落到兜底文案。
 */
function statusOf(err: unknown): number | null {
  const obj = err as
    | { __status?: unknown; statusCode?: unknown; response?: { status?: unknown } }
    | null
    | undefined;
  const raw = obj?.__status ?? obj?.statusCode ?? obj?.response?.status;
  return typeof raw === 'number' ? raw : null;
}

/** 失败兜底文案：409 是「这个版本号已被用过」，403 是权限，其余按通用失败。 */
function failureText(err: unknown, t: Translate): string {
  const status = statusOf(err);
  if (status === 409) return t('capabilities.versions.publishConflict');
  if (status === 403) return t('capabilities.versions.forbidden');
  return t('capabilities.versions.failed');
}

export interface CapabilitiesVersionsTabProps {
  onSelectCapability?: (cap: Capability) => void;
  onInspectSurface?: (cap: Capability) => void;
}

export default function CapabilitiesVersionsTab({
  onSelectCapability,
  onInspectSurface,
}: CapabilitiesVersionsTabProps = {}) {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);
  const queryClient = useQueryClient();

  const [pickedId, setPickedId] = useState<string | null>(null);
  const [includeYanked, setIncludeYanked] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [draftVersion, setDraftVersion] = useState('');
  const [draftChangelog, setDraftChangelog] = useState('');
  const [yankTarget, setYankTarget] = useState<CapabilityVersion | null>(null);
  const [yankReason, setYankReason] = useState('');
  const [rollbackTarget, setRollbackTarget] = useState<CapabilityVersion | null>(null);

  /**
   * 技能选择器的数据源复用市场列表（同一端点、同一可见性收窄），不新造一个
   * 「版本可写能力」接口——那会让两个列表的可见性判据各自漂移。
   */
  const caps = useQuery({
    queryKey: ['capabilities', 'versions-picker'],
    queryFn: ({ signal }) =>
      capabilitiesApi.page({ page: 1, pageSize: CAPABILITY_PAGE_SIZE * 5 }, signal),
  });
  const capRows = caps.data?.items ?? [];
  // 未选时缺省落到首行：进来就看到历史版本，比先要求点一次下拉更省事。
  const selected: Capability | null =
    capRows.find((row) => row.id === pickedId) ?? capRows[0] ?? null;
  const selectedId = selected?.id ?? null;

  useEffect(() => {
    if (selected && onSelectCapability) {
      onSelectCapability(selected);
    }
  }, [selected, onSelectCapability]);

  const versions = useQuery({
    queryKey: ['capabilities', 'versions', selectedId ?? '', includeYanked],
    enabled: selectedId !== null,
    queryFn: ({ signal }) =>
      versionsApi.list(selectedId as string, { includeYanked }, signal),
  });

  /** 任何写动作都会改能力行（版本/指纹），故失效整个 capabilities 前缀。 */
  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['capabilities'] });
  };

  const publish = useMutation({
    mutationFn: (payload: { version: string; changelog: string }) =>
      versionsApi.publish(selectedId as string, payload),
    onSuccess: () => {
      message.success(t('capabilities.versions.publishSuccess'));
      setPublishOpen(false);
      setDraftVersion('');
      setDraftChangelog('');
      refreshAll();
    },
    // showApiError 内部按 __toastedByClient 去重：拦截器已弹过就只留那一条。
    onError: (err) => showApiError(err, failureText(err, t)),
  });

  const yank = useMutation({
    mutationFn: (row: CapabilityVersion) =>
      versionsApi.yank(selectedId as string, row.version, { reason: yankReason }),
    onSuccess: () => {
      message.success(t('capabilities.versions.yankSuccess'));
      setYankTarget(null);
      setYankReason('');
      refreshAll();
    },
    onError: (err) => showApiError(err, failureText(err, t)),
  });

  const rollback = useMutation({
    mutationFn: (row: CapabilityVersion) =>
      versionsApi.rollback(selectedId as string, row.version),
    onSuccess: () => {
      message.success(t('capabilities.versions.rollbackSuccess'));
      setRollbackTarget(null);
      refreshAll();
    },
    onError: (err) => showApiError(err, failureText(err, t)),
  });

  const currentVersion = selected?.version ?? '';
  const rows = versions.data?.items ?? [];
  const listError = versions.error ?? null;

  const columns = buildVersionColumns({
    t,
    admin,
    currentVersion,
    onYank: (row) => {
      setYankReason('');
      setYankTarget(row);
    },
    onRollback: (row) => setRollbackTarget(row),
  });

  return (
    <>
      <section className="cx-card" data-testid="capabilities-versions">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('capabilities.versions.title')}</h2>
            <p className="cx-card-sub">{t('capabilities.versions.desc')}</p>
          </div>
          <div className="cx-card-tools">
            {selected && onInspectSurface ? (
              <Button
                icon={<SafetyCertificateOutlined aria-hidden />}
                data-testid="versions-surface-consent-btn"
                onClick={() => onInspectSurface(selected)}
              >
                {t('capabilities.surfaceConsent.btn')}
              </Button>
            ) : null}
            {admin ? (
              <Button
                type="primary"
                data-testid="versions-publish"
                disabled={selectedId === null}
                onClick={() => setPublishOpen(true)}
              >
                {t('capabilities.versions.publish')}
              </Button>
            ) : null}
            <Button
              icon={<ReloadOutlined aria-hidden />}
              loading={versions.isFetching}
              onClick={() => void versions.refetch()}
            >
              {t('capabilities.refresh')}
            </Button>
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
          {caps.error ? (
            <Alert
              type="error"
              showIcon
              title={t('capabilities.loadFailed')}
              style={{ marginBottom: 16 }}
            />
          ) : null}
          {listError ? (
            <Alert
              type="error"
              showIcon
              title={t('capabilities.versions.loadFailed')}
              style={{ marginBottom: 16 }}
            />
          ) : null}
          <div className="sys-form-row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
            <Select
              data-testid="versions-capability"
              value={selected?.id}
              placeholder={t('capabilities.versions.pick')}
              loading={caps.isLoading}
              options={capRows.map((row) => ({
                value: row.id,
                label: t('capabilities.versions.option', {
                  label: row.label,
                  version: row.version,
                }),
              }))}
              onChange={(value: string) => setPickedId(value)}
              showSearch
              optionFilterProp="label"
              style={{ width: 320, maxWidth: '100%' }}
            />
            <Checkbox
              data-testid="versions-include-yanked"
              checked={includeYanked}
              onChange={(e) => setIncludeYanked(e.target.checked)}
            >
              {t('capabilities.versions.includeYanked')}
            </Checkbox>
          </div>
          <Table<CapabilityVersion>
            data-testid="capabilities-versions-table"
            rootClassName="cx-table-scroll"
            rowKey="id"
            loading={versions.isLoading}
            dataSource={rows}
            scroll={{ x: 940 }}
            // 读失败由上方 Alert 唯一承担，表体不再补一句「没有历史版本」的假事实。
            locale={{
              emptyText: listError
                ? null
                : selected
                  ? t('capabilities.versions.empty')
                  : t('capabilities.versions.pickFirst'),
            }}
            pagination={false}
            columns={columns}
          />
        </div>
      </section>

      <Modal
        open={publishOpen}
        title={t('capabilities.versions.publishTitle')}
        onCancel={() => setPublishOpen(false)}
        onOk={() => publish.mutate({ version: draftVersion, changelog: draftChangelog })}
        confirmLoading={publish.isPending}
        okText={t('capabilities.versions.publishOk')}
        destroyOnHidden
      >
        <div className="sys-form-stack">
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.versions.publishVersion')}</span>
            <Input
              data-testid="versions-publish-version"
              value={draftVersion}
              placeholder={t('capabilities.versions.publishVersionPlaceholder')}
              onChange={(e) => setDraftVersion(e.target.value)}
              style={{ width: 220 }}
            />
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.versions.publishChangelog')}</span>
            <Input.TextArea
              data-testid="versions-publish-changelog"
              value={draftChangelog}
              rows={3}
              onChange={(e) => setDraftChangelog(e.target.value)}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={yankTarget !== null}
        title={t('capabilities.versions.yankTitle')}
        onCancel={() => setYankTarget(null)}
        onOk={() => {
          if (yankTarget) yank.mutate(yankTarget);
        }}
        confirmLoading={yank.isPending}
        okText={t('capabilities.versions.yankOk')}
        okButtonProps={{ danger: true }}
        destroyOnHidden
      >
        <div className="sys-form-stack">
          <Text>{t('capabilities.versions.yankConfirm')}</Text>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.versions.yankReason')}</span>
            <Input
              data-testid="versions-yank-reason"
              value={yankReason}
              placeholder={t('capabilities.versions.yankReasonPlaceholder')}
              onChange={(e) => setYankReason(e.target.value)}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={rollbackTarget !== null}
        title={t('capabilities.versions.rollbackTitle')}
        onCancel={() => setRollbackTarget(null)}
        onOk={() => {
          if (rollbackTarget) rollback.mutate(rollbackTarget);
        }}
        confirmLoading={rollback.isPending}
        okText={t('capabilities.versions.rollbackOk')}
        destroyOnHidden
      >
        <Text>
          {t('capabilities.versions.rollbackConfirm', {
            version: rollbackTarget?.version ?? '',
          })}
        </Text>
      </Modal>
    </>
  );
}
