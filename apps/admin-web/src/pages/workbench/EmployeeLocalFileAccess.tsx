import { useEffect, useRef, useState } from 'react';
import { Button, Input, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { client } from '../../api/client';
import { getDesktopBridge, type DesktopBridge } from '../../api/desktop-bridge';
import { useAuthStore } from '../../store/auth';
import type { components } from '../../types/generated/api-types';
import { normalizeEmployeeFileAccessResult, type EmployeeFileAccessResult } from '../../utils/employee-file-access-result';

const ELIGIBLE_STATUSES = new Set(['pending', 'running', 'waiting_input', 'succeeded']);
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CreateFileAccessRequest = components['schemas']['EmployeeLocalFileRequestResponseDto'];

function requestError(error: unknown): EmployeeFileAccessResult {
  const { __status, errorCode } = (error ?? {}) as { __status?: unknown; errorCode?: unknown };
  if (__status === 401 || __status === 403 || __status === 409 || errorCode === 'AUTH_REQUIRED') return { status: 'unavailable' };
  return { status: 'failed' };
}

function resultMessage(t: (key: string) => string, status: EmployeeFileAccessResult['status']): string {
  switch (status) {
    case 'answered': return t('workbench.localFileAccess.answered');
    case 'cancelled': return t('workbench.localFileAccess.cancelled');
    case 'denied': return t('workbench.localFileAccess.denied');
    case 'unavailable': return t('workbench.localFileAccess.unavailable');
    case 'unsupported': return t('workbench.localFileAccess.unsupported');
    case 'failed': return t('workbench.localFileAccess.failed');
  }
}

export default function EmployeeLocalFileAccess({ sessionId, kind, status }: { sessionId: string; kind: string; status: string }) {
  const request = getDesktopBridge()?.requestEmployeeFileAccess;
  const authenticated = useAuthStore((state) => Boolean(state.refreshToken));
  const userId = useAuthStore((state) => state.user?.id);
  if (!request || !authenticated || kind !== 'employee_chat' || !ELIGIBLE_STATUSES.has(status)) return null;
  return <LocalFileQuestion key={`${userId ?? 'current'}:${sessionId}`} sessionId={sessionId} request={request} />;
}

function LocalFileQuestion({ sessionId, request }: {
  sessionId: string;
  request: NonNullable<DesktopBridge['requestEmployeeFileAccess']>;
}) {
  const { t } = useTranslation();
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<EmployeeFileAccessResult | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const toggleOpen = () => {
    if (active.current) return;
    if (open) {
      setQuestion('');
      setResult(null);
    }
    setOpen(!open);
  };

  const submit = async () => {
    const input = question.trim();
    if (active.current || !input || input.length > 4_000) return;
    const controller = new AbortController();
    active.current = controller;
    setResult(null);
    setPending(true);
    try {
      const ticket = await client.post<CreateFileAccessRequest>(
        `/employee-desk/local-file-access/sessions/${encodeURIComponent(sessionId)}`,
        undefined,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (!ticket || typeof ticket.requestId !== 'string' || !UUID_SHAPE.test(ticket.requestId)) {
        setResult({ status: 'failed' });
        return;
      }
      const received = await request(ticket.requestId, input);
      if (!controller.signal.aborted) setResult(normalizeEmployeeFileAccessResult(received));
    } catch (error) {
      if (!controller.signal.aborted) setResult(requestError(error));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return (
    <details open={open}>
      <summary
        data-testid="workbench-employee-file-access-toggle"
        aria-disabled={pending}
        onClick={(event) => {
          event.preventDefault();
          toggleOpen();
        }}
      >
        {t('workbench.localFileAccess.title')}
      </summary>
      <Space vertical size="small" style={{ padding: 'var(--space-sm)', width: '100%' }}>
        <label htmlFor="workbench-local-file-access-question">{t('workbench.localFileAccess.question')}</label>
        <Input.TextArea
          id="workbench-local-file-access-question"
          data-testid="workbench-employee-file-access-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={4_000}
          disabled={pending}
          autoSize={{ minRows: 2, maxRows: 5 }}
        />
        <Typography.Text id="workbench-local-file-access-detail" type="secondary">
          {t('workbench.localFileAccess.detail')}
        </Typography.Text>
        <Button
          size="small"
          disabled={!question.trim()}
          loading={pending}
          onClick={() => void submit()}
          data-testid="workbench-request-employee-file-access"
          aria-describedby="workbench-local-file-access-detail"
        >
          {t('workbench.localFileAccess.request')}
        </Button>
        {result ? (
          <Typography.Text role="status" data-testid="workbench-employee-file-access-result" data-status={result.status}>
            {resultMessage(t, result.status)}
          </Typography.Text>
        ) : null}
        {result?.status === 'answered' ? (
          <Typography.Paragraph data-testid="workbench-employee-file-access-answer" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {result.answer}
          </Typography.Paragraph>
        ) : null}
      </Space>
    </details>
  );
}
