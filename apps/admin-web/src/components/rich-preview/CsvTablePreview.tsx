/**
 * CSV / TSV / JSON 对象数组交互式表格预览器：
 *  - RFC 4180 引号转义解析，默认展示前 1000 行并对超大文件给出温和截断提示；
 *  - 支持全列关键词过滤、列智能排序、单击单元格复制、一键复制 TSV/CSV 与下载 CSV。
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Empty, Input, Space, Table, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { CopyOutlined, DownloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import {
  DEFAULT_CSV_MAX_ROWS,
  compareTableCells,
  downloadTextFile,
  parseDelimitedTable,
  parseJsonTable,
  serializeCsv,
  serializeTsv,
} from './csv-table.util';
import { useRichPreviewI18n } from './rich-preview-i18n';

const { Text } = Typography;

export interface CsvTablePreviewProps {
  /** CSV / TSV / JSON 对象数组原文 */
  content: string;
  /** 格式类型（默认 'csv'） */
  format?: 'csv' | 'tsv' | 'json';
  /** 分隔符覆盖（仅 csv/tsv 有效） */
  delimiter?: ',' | '\t' | 'auto';
  /** 文件名（用于导出 CSV 命名） */
  fileName?: string;
  /** 后端预览字节是否已截断 */
  sourceTruncated?: boolean;
  /** 最大物化行数（默认 1000） */
  maxRows?: number;
  /** 表格纵向滚动高度（默认 400） */
  scrollY?: number;
  /** 可选完整文件下载回调 */
  onDownloadFull?: () => void | Promise<void>;
}

interface TableRowRecord {
  __rowKey: number;
  __cells: string[];
  [colKey: string]: string | number | string[];
}

function buildCsvDownloadName(fileName?: string): string {
  if (!fileName) return 'table-export.csv';
  const base = fileName.split(/[\\/]/).pop() ?? 'table-export';
  if (/\.csv$/i.test(base)) return base;
  const stem = base.replace(/\.[^.]+$/, '');
  return `${stem || 'table-export'}.csv`;
}

export default function CsvTablePreview({
  content,
  format = 'csv',
  delimiter,
  fileName,
  sourceTruncated = false,
  maxRows = DEFAULT_CSV_MAX_ROWS,
  scrollY = 400,
  onDownloadFull,
}: CsvTablePreviewProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [keyword, setKeyword] = useState('');

  const parsed = useMemo(() => {
    if (format === 'json') {
      return (
        parseJsonTable(content, maxRows) ?? {
          columns: [],
          rows: [],
          shownRows: 0,
          totalRows: 0,
          isRowCapped: false,
        }
      );
    }
    const sep = delimiter ?? (format === 'tsv' ? '\t' : ',');
    return parseDelimitedTable(content, sep, maxRows);
  }, [content, format, delimiter, maxRows]);

  const allRecords = useMemo<TableRowRecord[]>(() => {
    return parsed.rows.map((cells, rowIndex) => {
      const rec: TableRowRecord = { __rowKey: rowIndex, __cells: cells };
      for (const col of parsed.columns) {
        rec[col.key] = cells[col.index] ?? '';
      }
      return rec;
    });
  }, [parsed]);

  const filteredRecords = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return allRecords;
    return allRecords.filter((rec) =>
      rec.__cells.some((cell) => cell.toLowerCase().includes(q)),
    );
  }, [allRecords, keyword]);

  const headers = useMemo(() => parsed.columns.map((c) => c.title), [parsed.columns]);

  const handleCopyCell = async (value: string) => {
    const ok = await copyText(value);
    if (ok) {
      message.success(rt('richPreview.copiedCell'));
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const handleCopyTsv = async () => {
    const tsv = serializeTsv(
      headers,
      filteredRecords.map((r) => r.__cells),
    );
    const ok = await copyText(tsv);
    if (ok) {
      message.success(rt('richPreview.copiedTsv'));
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const handleCopyCsv = async () => {
    const csv = serializeCsv(
      headers,
      filteredRecords.map((r) => r.__cells),
      false,
    );
    const ok = await copyText(csv);
    if (ok) {
      message.success(rt('richPreview.copiedCsv'));
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const handleDownloadCsv = () => {
    const csv = serializeCsv(
      headers,
      filteredRecords.map((r) => r.__cells),
      true,
    );
    downloadTextFile(csv, buildCsvDownloadName(fileName), 'text/csv;charset=utf-8');
  };

  const columns = useMemo<ColumnsType<TableRowRecord>>(() => {
    return parsed.columns.map((col) => ({
      title: col.title,
      dataIndex: col.key,
      key: col.key,
      ellipsis: { showTitle: false },
      sorter: (a, b) =>
        compareTableCells(String(a[col.key] ?? ''), String(b[col.key] ?? '')),
      render: (raw: unknown) => {
        const text = String(raw ?? '');
        return (
          <Tooltip title={text ? `${text} (${rt('richPreview.csvClickCellTip')})` : undefined}>
            <span
              role="button"
              tabIndex={0}
              data-testid="csv-cell"
              onClick={() => void handleCopyCell(text)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void handleCopyCell(text);
                }
              }}
              style={{
                display: 'inline-block',
                maxWidth: 320,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                verticalAlign: 'bottom',
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
              }}
            >
              {text}
            </span>
          </Tooltip>
        );
      },
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed.columns, rt, t]);

  if (parsed.columns.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={rt('richPreview.csvEmpty')}
      />
    );
  }

  return (
    <div data-testid="csv-table-preview" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {(parsed.isRowCapped || sourceTruncated) && (
        <Alert
          type={sourceTruncated ? 'warning' : 'info'}
          showIcon
          data-testid="csv-truncation-alert"
          title={
            sourceTruncated
              ? rt('richPreview.csvTruncatedSource')
              : rt('richPreview.csvTruncatedRows', {
                  shown: parsed.shownRows,
                  total: parsed.totalRows,
                })
          }
          action={
            onDownloadFull ? (
              <Button size="small" icon={<DownloadOutlined />} onClick={() => void onDownloadFull()}>
                {t('artifacts.download')}
              </Button>
            ) : undefined
          }
        />
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <Space size={8} wrap>
          <Input
            size="small"
            allowClear
            data-testid="csv-filter-input"
            prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
            placeholder={rt('richPreview.csvFilterPlaceholder')}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 240 }}
          />
          <Text type="secondary" style={{ fontSize: 12 }} data-testid="csv-row-count">
            {rt('richPreview.csvRowCount', {
              filtered: filteredRecords.length,
              total: parsed.shownRows,
              cols: parsed.columns.length,
            })}
          </Text>
        </Space>

        <Space size={6} wrap>
          <Tooltip title={rt('richPreview.copyTsvTip')}>
            <Button
              size="small"
              data-testid="csv-copy-tsv-btn"
              icon={<CopyOutlined />}
              onClick={() => void handleCopyTsv()}
            >
              {rt('richPreview.copyTsv')}
            </Button>
          </Tooltip>
          <Button
            size="small"
            data-testid="csv-copy-csv-btn"
            icon={<CopyOutlined />}
            onClick={() => void handleCopyCsv()}
          >
            {rt('richPreview.copyCsv')}
          </Button>
          <Button
            size="small"
            data-testid="csv-download-btn"
            icon={<DownloadOutlined />}
            onClick={handleDownloadCsv}
          >
            {rt('richPreview.downloadCsv')}
          </Button>
        </Space>
      </div>

      <Table<TableRowRecord>
        size="small"
        bordered
        rowKey="__rowKey"
        columns={columns}
        dataSource={filteredRecords}
        scroll={{ x: 'max-content', y: scrollY }}
        pagination={
          filteredRecords.length > 20
            ? {
                defaultPageSize: 50,
                pageSizeOptions: [20, 50, 100, 200],
                showSizeChanger: true,
                size: 'small',
              }
            : false
        }
        locale={{
          emptyText: keyword.trim() ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={rt('richPreview.csvNoMatch')}
            >
              <Button size="small" onClick={() => setKeyword('')}>
                {t('common.clearFilters')}
              </Button>
            </Empty>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={rt('richPreview.csvEmpty')}
            />
          ),
        }}
      />
    </div>
  );
}
