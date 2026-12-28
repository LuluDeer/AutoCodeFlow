import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Tag,
  Typography,
  theme,
} from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../utils/timeFormat';
import { getErrMsg } from '../../utils/error';
import {
  fetchExecutorOplog,
  type ExecutorOplogResponse,
} from './executor-oplog.api';

const { Text } = Typography;

const TAIL_OPTIONS = [100, 200, 500] as const;
type TailOption = (typeof TAIL_OPTIONS)[number];

export interface ExecutorOpsLogsDrawerProps {
  open: boolean;
  onClose: () => void;
  executorId: string;
  executorName: string;
  isOnline: boolean;
  dispatchMode?: 'push' | 'pull';
}

function lineSeverityColor(line: string, token: ReturnType<typeof theme.useToken>['token']): string | undefined {
  if (/\b(ERROR|FATAL)\b/i.test(line) || /"level"\s*:\s*"error"/i.test(line)) {
    return token.colorError;
  }
  if (/\bWARN(?:ING)?\b/i.test(line) || /"level"\s*:\s*"warn"/i.test(line)) {
    return token.colorWarning;
  }
  return undefined;
}

/**
 * Wave 41 Slice F (F-1): Live executor process/ops log viewer drawer.
 * Supports tail selector (100/200/500), refresh (cache bypass), client-side
 * search filter, retention metadata display, and graceful offline/pull states.
 */
export default function ExecutorOpsLogsDrawer({
  open,
  onClose,
  executorId,
  executorName,
  isOnline,
  dispatchMode,
}: ExecutorOpsLogsDrawerProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  const [tail, setTail] = useState<TailOption>(200);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ExecutorOplogResponse | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false, signal?: AbortSignal) => {
      if (!executorId) return;
      setLoading(true);
      setRequestError(null);
      try {
        const resp = await fetchExecutorOplog(executorId, {
          tail,
          refresh,
          signal,
        });
        if (!signal?.aborted) {
          setData(resp);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setRequestError(getErrMsg(err));
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [executorId, tail],
  );

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [open, load]);

  useEffect(() => {
    setData(null);
    setRequestError(null);
    setSearch('');
  }, [executorId]);

  const filteredLines = useMemo(() => {
    const lines = data?.lines ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((line) => line.toLowerCase().includes(q));
  }, [data?.lines, search]);

  const structuredErrorTitle = useMemo(() => {
    if (!data || data.ok) return null;
    switch (data.errorCode) {
      case 'OFFLINE':
        return t('executorDetail.oplog.error.offline');
      case 'PULL_ONLY':
        return t('executorDetail.oplog.error.pullOnly');
      case 'UNAUTHORIZED':
        return t('executorDetail.oplog.error.unauthorized');
      default:
        return t('executorDetail.oplog.error.unreachable');
    }
  }, [data, t]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="large"
      title={
        <Space size={8} wrap>
          <span>{t('executorDetail.oplog.title')}</span>
          <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
            {executorName}
          </Text>
          {dispatchMode === 'pull' && <Tag color="gold">pull</Tag>}
          {!isOnline && <Tag>{t('executorDetail.oplog.tag.offline')}</Tag>}
        </Space>
      }
      extra={
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void load(true)}
          data-testid="executor-oplog-refresh-btn"
        >
          {t('executorDetail.oplog.refresh')}
        </Button>
      }
      styles={{
        body: {
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: 16,
          height: '100%',
        },
      }}
    >
      {/* Controls bar: tail selector + search filter */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Space size={8} align="center">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('executorDetail.oplog.tailLabel')}
          </Text>
          <Segmented
            size="small"
            value={tail}
            options={TAIL_OPTIONS.map((n) => ({
              label: `${n}`,
              value: n,
            }))}
            onChange={(val) => setTail(val as TailOption)}
            data-testid="executor-oplog-tail-selector"
          />
        </Space>
        <Input
          allowClear
          size="small"
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('executorDetail.oplog.searchPlaceholder')}
          style={{ width: 240, maxWidth: '100%' }}
          data-testid="executor-oplog-search-input"
        />
      </div>

      {/* Metadata strip */}
      {data && (
        <Space size={8} wrap style={{ fontSize: 12 }}>
          <Tag color={data.cached ? 'default' : 'green'}>
            {data.cached
              ? t('executorDetail.oplog.cached')
              : t('executorDetail.oplog.live')}
          </Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {search.trim()
              ? t('executorDetail.oplog.matched', {
                  filtered: filteredLines.length,
                  total: data.lines.length,
                  buffered: data.totalBuffered,
                })
              : t('executorDetail.oplog.shown', {
                  total: data.lines.length,
                  buffered: data.totalBuffered,
                })}
          </Text>
          {data.logRetentionDays != null && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('executorDetail.oplog.retention', {
                days: data.logRetentionDays,
              })}
            </Text>
          )}
          {data.oldestLogAt && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('executorDetail.oplog.oldest', {
                time: formatDateTime(data.oldestLogAt),
              })}
            </Text>
          )}
          {data.collectedAt && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('executorDetail.oplog.collectedAt', {
                time: formatDateTime(data.collectedAt),
              })}
            </Text>
          )}
        </Space>
      )}

      {/* Network/HTTP error */}
      {requestError && (
        <Alert
          type="error"
          showIcon
          title={t('executorDetail.oplog.loadFailed')}
          description={requestError}
        />
      )}

      {/* Graceful structured error (OFFLINE / PULL_ONLY / UNREACHABLE / UNAUTHORIZED) */}
      {data && !data.ok && structuredErrorTitle && (
        <Alert
          type="warning"
          showIcon
          title={structuredErrorTitle}
          description={data.errorMessage}
          data-testid="executor-oplog-unavailable-alert"
        />
      )}

      {/* Monospace viewer */}
      <div
        data-testid="executor-oplog-viewer"
        style={{
          flex: 1,
          minHeight: 260,
          overflowY: 'auto',
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgLayout,
          padding: 12,
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
          fontSize: 12,
          lineHeight: 1.55,
        }}
      >
        {loading && !data ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
            <Spin />
          </div>
        ) : filteredLines.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              search.trim()
                ? t('executorDetail.oplog.noMatch')
                : t('executorDetail.oplog.empty')
            }
          />
        ) : (
          filteredLines.map((line, idx) => (
            <div
              key={`${idx}-${line.slice(0, 24)}`}
              style={{
                display: 'flex',
                gap: 10,
                paddingBlock: 1,
                borderBottom: `1px solid ${token.colorSplit}`,
                color: lineSeverityColor(line, token) ?? token.colorText,
              }}
            >
              <span
                style={{
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                  minWidth: 32,
                  textAlign: 'right',
                  flexShrink: 0,
                }}
              >
                {idx + 1}
              </span>
              <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                {line}
              </span>
            </div>
          ))
        )}
      </div>
    </Drawer>
  );
}
