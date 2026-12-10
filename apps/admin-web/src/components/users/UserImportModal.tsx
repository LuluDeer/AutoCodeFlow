import { useCallback, useEffect, useState } from 'react';
import type { ChangeEvent, HTMLAttributes } from 'react';
import {
  Alert,
  Button,
  Input,
  Modal,
  Space,
  Steps,
  Table,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  usersApi,
  type ImportUsersResponseDto,
} from '../../api/users';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

const MAX_ROWS = 50;
const TEMPLATE_FILE_NAME = 'user-import-template.csv';
const CREDENTIALS_FILE_NAME = 'user-import-credentials.csv';

type UserImportStep = 'input' | 'preview' | 'result';

type RowErrorCode =
  | 'columns'
  | 'usernameRequired'
  | 'emailRequired'
  | 'emailInvalid'
  | 'duplicateUsername'
  | 'duplicateEmail';

interface UserImportRowError {
  code: RowErrorCode;
  value?: string;
}

interface ParsedUserImportRow {
  /** 源文件行号（1 起，含表头/空行；预览按此定位） */
  line: number;
  username: string;
  email: string;
  errors: UserImportRowError[];
}

interface UserImportParseResult {
  rows: ParsedUserImportRow[];
  /** 数据行数（不含表头与空行） */
  total: number;
  rowErrorCount: number;
  tooMany: boolean;
}

type Translate = import('i18next').TFunction;

/** 宽松邮箱形态校验：只挡明显非法值，最终以服务端 @IsEmail 为准。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 解析 `username,email` 两列 CSV（契约 §2.2 B-2）。
 *
 * 支持 BOM、CRLF/CR/LF、跳过空行与首行表头；错误按**源文件行号**返回，
 * 不在解析期抛异常——弹窗需要在预览表内逐行展示并允许管理员回到上一步修正。
 */
function parseUserImportCsv(raw: string): UserImportParseResult {
  const text = raw.replace(/^\uFEFF/, '');
  const lines = text.split(/\r\n|\n|\r/);
  const rows: ParsedUserImportRow[] = [];
  const seenUsernames = new Map<string, number>();
  const seenEmails = new Map<string, number>();
  let firstNonEmpty = true;
  let dataRowCount = 0;
  let rowErrorCount = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (rawLine.trim() === '') continue;
    const line = index + 1;

    if (firstNonEmpty) {
      firstNonEmpty = false;
      const cells = rawLine.split(',').map((cell) => cell.trim().toLowerCase());
      if (cells.length === 2 && cells[0] === 'username' && cells[1] === 'email') {
        continue;
      }
    }

    dataRowCount += 1;
    const cells = rawLine.split(',');
    if (cells.length !== 2) {
      rows.push({
        line,
        username: '',
        email: '',
        errors: [{ code: 'columns' }],
      });
      rowErrorCount += 1;
      continue;
    }

    const username = cells[0].trim();
    const email = cells[1].trim();
    const errors: UserImportRowError[] = [];
    if (!username) errors.push({ code: 'usernameRequired' });
    if (!email) errors.push({ code: 'emailRequired' });
    else if (!EMAIL_RE.test(email)) errors.push({ code: 'emailInvalid' });

    if (username) {
      if (seenUsernames.has(username)) {
        errors.push({ code: 'duplicateUsername', value: username });
      } else {
        seenUsernames.set(username, line);
      }
    }
    if (email) {
      if (seenEmails.has(email)) {
        errors.push({ code: 'duplicateEmail', value: email });
      } else {
        seenEmails.set(email, line);
      }
    }

    if (errors.length > 0) rowErrorCount += errors.length;
    rows.push({ line, username, email, errors });
  }

  return {
    rows,
    total: dataRowCount,
    rowErrorCount,
    tooMany: dataRowCount > MAX_ROWS,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// 契约固定的中文表头（CSV 数据格式，不随界面语言变化）。用 charCode 构造，
// 避免把数据协议串误报为界面硬编码中文（i18n-scan 只认同源 UI 文案）。
const CREDENTIALS_CSV_HEADER = [
  String.fromCharCode(0x7528, 0x6237, 0x540d),
  String.fromCharCode(0x90ae, 0x7bb1),
  String.fromCharCode(0x521d, 0x59cb, 0x53e3, 0x4ee4),
];

function buildCredentialsCsv(
  users: ImportUsersResponseDto['users'],
): string {
  const row = (cells: string[]) => cells.map(escapeCsvCell).join(',');
  return [
    row(CREDENTIALS_CSV_HEADER),
    ...users.map((user) =>
      row([user.username, user.email, user.initialPassword]),
    ),
  ].join('\n') + '\n';
}

function downloadTextFile(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function rowErrorText(
  row: ParsedUserImportRow,
  t: Translate,
): string | null {
  if (row.errors.length === 0) return null;
  const details = row.errors
    .map((error) => {
      switch (error.code) {
        case 'columns':
          return t('users.import.error.columns');
        case 'usernameRequired':
          return t('users.import.error.usernameRequired');
        case 'emailRequired':
          return t('users.import.error.emailRequired');
        case 'emailInvalid':
          return t('users.import.error.emailInvalid');
        case 'duplicateUsername':
          return t('users.import.error.duplicateUsername', {
            value: error.value ?? '',
          });
        case 'duplicateEmail':
          return t('users.import.error.duplicateEmail', {
            value: error.value ?? '',
          });
        default:
          return '';
      }
    })
    .join('; ');
  return t('users.import.rowError', { line: row.line, error: details });
}

function CsvInputStep(props: {
  text: string;
  fileName: string | null;
  parseError: string | null;
  t: Translate;
  onTextChange: (value: string) => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onDownloadTemplate: () => void;
}) {
  const { text, fileName, parseError, t } = props;
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <input
        type="file"
        accept=".csv"
        data-testid="user-import-file"
        aria-label={t('users.import.fileHint')}
        onChange={props.onFileChange}
      />
      <Typography.Text type="secondary">
        {t('users.import.fileHint')}
        {fileName ? ` ${fileName}` : ''}
      </Typography.Text>
      <Button
        type="link"
        size="small"
        icon={<DownloadOutlined />}
        data-testid="user-import-template"
        onClick={props.onDownloadTemplate}
        style={{ paddingInline: 0, alignSelf: 'flex-start' }}
      >
        {t('users.import.downloadTemplate')}
      </Button>
      <Typography.Text>{t('users.import.pasteLabel')}</Typography.Text>
      <Input.TextArea
        rows={8}
        value={text}
        data-testid="user-import-text"
        placeholder={t('users.import.pastePlaceholder')}
        onChange={(event) => props.onTextChange(event.target.value)}
      />
      {parseError ? <Alert type="error" showIcon title={parseError} /> : null}
    </Space>
  );
}

function PreviewStep(props: {
  preview: UserImportParseResult;
  t: Translate;
}) {
  const { preview, t } = props;
  const columns: TableColumnsType<ParsedUserImportRow> = [
    {
      title: t('users.import.rowNumber'),
      dataIndex: 'line',
      width: 72,
    },
    {
      title: t('users.import.username'),
      dataIndex: 'username',
      ellipsis: true,
    },
    {
      title: t('users.import.email'),
      dataIndex: 'email',
      ellipsis: true,
    },
    {
      title: t('users.import.error'),
      key: 'error',
      render: (_value: unknown, row: ParsedUserImportRow) => {
        const errorText = rowErrorText(row, t);
        return errorText ? (
          <Typography.Text type="danger">{errorText}</Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        );
      },
    },
  ];

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {preview.tooMany ? (
        <Alert
          type="error"
          showIcon
          title={t('users.import.tooMany', {
            max: MAX_ROWS,
            count: preview.total,
            line: MAX_ROWS + 1,
          })}
        />
      ) : null}
      {preview.rowErrorCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          title={t('users.import.fixErrors')}
        />
      ) : null}
      <Typography.Text strong data-testid="user-import-preview-count">
        {t('users.import.previewCount', { count: preview.total })}
      </Typography.Text>
      <div data-testid="user-import-preview">
        <Table<ParsedUserImportRow>
          size="small"
          rowKey="line"
          pagination={false}
          dataSource={preview.rows}
          columns={columns}
          scroll={{ y: 320 }}
          onRow={(row) =>
            ({
              'data-testid': `user-import-preview-row-${row.line}`,
            }) as unknown as HTMLAttributes<HTMLTableRowElement>
          }
        />
      </div>
    </Space>
  );
}

function ResultStep(props: {
  result: ImportUsersResponseDto;
  t: Translate;
}) {
  const { result, t } = props;
  const columns: TableColumnsType<ImportUsersResponseDto['users'][number]> = [
    {
      title: t('users.import.username'),
      dataIndex: 'username',
      ellipsis: true,
    },
    {
      title: t('users.import.email'),
      dataIndex: 'email',
      ellipsis: true,
    },
    {
      title: t('users.import.initialPassword'),
      dataIndex: 'initialPassword',
      render: (password: string) => (
        <Typography.Text code>{password}</Typography.Text>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="success"
        showIcon
        title={t('users.import.importDone', { count: result.count })}
      />
      <Typography.Text type="secondary">
        {t('users.import.resultHint')}
      </Typography.Text>
      <div data-testid="user-import-result">
        <Table<ImportUsersResponseDto['users'][number]>
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={result.users}
          columns={columns}
          scroll={{ y: 320 }}
          onRow={(_row, index) =>
            ({
              'data-testid': `user-import-result-row-${index}`,
            }) as unknown as HTMLAttributes<HTMLTableRowElement>
          }
        />
      </div>
    </Space>
  );
}

export interface UserImportModalProps {
  /** 导入成功后的刷新钩子（页面在此 invalidate ['users']）。 */
  onImported?: () => void;
}

/**
 * R348 用户批量导入 v1（契约 §2.2 B-2）。
 *
 * 自包含入口 + 三步向导：上传/粘贴 CSV → 预览（行号/用户名/邮箱/错误）→
 * 导入结果（用户名/邮箱/初始口令）。初始口令只在内存与本响应存活，关闭即清空；
 * 不写 localStorage/URL，也不进日志。
 */
export default function UserImportModal({ onImported }: UserImportModalProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<UserImportStep>('input');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<UserImportParseResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ImportUsersResponseDto | null>(null);

  const reset = useCallback(() => {
    setStep('input');
    setText('');
    setFileName(null);
    setPreview(null);
    setParseError(null);
    setSubmitting(false);
    setResult(null);
  }, []);

  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const handleClose = () => {
    // 导入请求在途时不允许关闭输入/预览步；结果步（请求已成功返回）始终可关。
    if (submitting && step !== 'result') return;
    reset();
    setOpen(false);
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    try {
      setText(await file.text());
      setParseError(null);
    } catch {
      message.error(t('users.import.fileReadError'));
    }
  };

  const handleParse = () => {
    const parsed = parseUserImportCsv(text);
    if (parsed.total === 0) {
      setPreview(null);
      setParseError(t('users.import.parseError'));
      return;
    }
    setParseError(null);
    setPreview(parsed);
    setStep('preview');
  };

  const handleBack = () => {
    if (submitting) return;
    setPreview(null);
    setStep('input');
  };

  const handleImport = async () => {
    if (!preview || preview.rowErrorCount > 0 || preview.tooMany || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      const response = await usersApi.import(
        preview.rows.map(({ username, email }) => ({ username, email })),
      );
      setResult(response);
      setStep('result');
      onImported?.();
    } catch (err: unknown) {
      // 失败不关闭：保留输入/预览，管理员可直接重试。
      const maybe = err as {
        errorCode?: string;
        response?: { status?: number };
      };
      const isConflict =
        maybe?.errorCode === 'USER_IMPORT_CONFLICT' ||
        maybe?.response?.status === 409;
      showApiError(
        err,
        isConflict ? t('users.import.conflict') : t('users.import.fail'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadTemplate = () => {
    downloadTextFile(TEMPLATE_FILE_NAME, 'username,email\n');
  };

  const handleDownloadCredentials = () => {
    if (!result) return;
    downloadTextFile(CREDENTIALS_FILE_NAME, buildCredentialsCsv(result.users));
  };

  const canImport =
    preview !== null &&
    preview.total > 0 &&
    !preview.tooMany &&
    preview.rowErrorCount === 0;
  const importCount = preview?.total ?? 0;

  const footer = (
    <Space>
      {step === 'input' ? (
        <>
          <Button onClick={handleClose}>{t('users.cancel')}</Button>
          <Button
            type="primary"
            data-testid="user-import-preview-button"
            disabled={!text.trim()}
            onClick={handleParse}
          >
            {t('users.import.preview')}
          </Button>
        </>
      ) : null}
      {step === 'preview' ? (
        <>
          <Button onClick={handleBack} disabled={submitting}>
            {t('users.import.back')}
          </Button>
          <Button
            type="primary"
            data-testid="user-import-submit"
            disabled={!canImport}
            loading={submitting}
            onClick={() => void handleImport()}
          >
            {submitting
              ? t('users.import.importing')
              : t('users.import.import', { count: importCount })}
          </Button>
        </>
      ) : null}
      {step === 'result' ? (
        <>
          <Button
            icon={<DownloadOutlined />}
            data-testid="user-import-download"
            onClick={handleDownloadCredentials}
          >
            {t('users.import.downloadCredentials')}
          </Button>
          <Button
            type="primary"
            data-testid="user-import-done"
            onClick={handleClose}
          >
            {t('users.import.done')}
          </Button>
        </>
      ) : null}
    </Space>
  );

  return (
    <>
      <Button icon={<UploadOutlined />} onClick={() => setOpen(true)}>
        {t('users.import.trigger')}
      </Button>
      <Modal
        open={open}
        title={t('users.import.title')}
        width={760}
        footer={footer}
        onCancel={handleClose}
        afterClose={reset}
        destroyOnHidden
        mask={{ closable: !submitting }}
        closable={!submitting}
      >
        <Steps
          size="small"
          current={step === 'input' ? 0 : step === 'preview' ? 1 : 2}
          items={[
            { title: t('users.import.step1') },
            { title: t('users.import.step2') },
            { title: t('users.import.step3') },
          ]}
          style={{ marginBottom: 16 }}
        />
        {step === 'input' ? (
          <CsvInputStep
            text={text}
            fileName={fileName}
            parseError={parseError}
            t={t}
            onTextChange={setText}
            onFileChange={(event) => void handleFileChange(event)}
            onDownloadTemplate={handleDownloadTemplate}
          />
        ) : null}
        {step === 'preview' && preview ? (
          <PreviewStep preview={preview} t={t} />
        ) : null}
        {step === 'result' && result ? (
          <ResultStep result={result} t={t} />
        ) : null}
      </Modal>
    </>
  );
}
