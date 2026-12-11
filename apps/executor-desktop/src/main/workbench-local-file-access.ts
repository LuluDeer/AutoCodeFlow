import { acfFetch } from './acf-console/client';
import { parseHttpUrl } from './security-policy';
import { singleLineForConsent, type SelectedEmployeeFile } from './workbench-local-file-access-reader';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 10_000;
const ANSWER_TIMEOUT_MS = 35_000;
const TICKET_LIFETIME_MS = 5 * 60_000;
const UNAVAILABLE_HTTP_CODES = new Set([401, 403, 404, 409, 410, 422]);

type RejectedStatus = 'denied' | 'cancelled' | 'unavailable' | 'failed' | 'unsupported';
export type EmployeeFileAccessResult = { status: 'answered'; answer: string } | { status: RejectedStatus };
export type EmployeeFileSelection = { status: 'selected'; file: SelectedEmployeeFile } | { status: 'cancelled' | 'unsupported' };

export interface EmployeeFileAccessRequest {
  baseUrl: string;
  nodeId: string;
  accessToken: string;
  machineToken: string;
  fetch: typeof fetch;
  isCurrent: () => boolean;
  pick: (signal: AbortSignal) => Promise<EmployeeFileSelection>;
  confirm: (employeeName: string, fileName: string, signal: AbortSignal) => Promise<number>;
  observeInvalidation: (invalidate: () => void) => () => void;
}

/** A separate workbench-specific fence before any device credentials are used. */
export function employeeFileAccessBaseUrl(raw: unknown): string | null {
  const parsed = parseHttpUrl(raw);
  if (!parsed.ok) return null;
  const { url } = parsed;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function isEmployeeFileAccessId(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value);
}

function employeeNameOf(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const { employeeName, sessionId } = value as { employeeName?: unknown; sessionId?: unknown };
  if (typeof employeeName !== 'string' || !isEmployeeFileAccessId(sessionId)) return null;
  return singleLineForConsent(employeeName).trim().slice(0, 160) || null;
}

/** Send credentials only to the exact generated URL, with no redirect or 401 replay. */
function postTicket(
  request: EmployeeFileAccessRequest, path: string, body: Record<string, string>, signal: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
) {
  const allowedUrl = `${request.baseUrl}${path}`;
  return acfFetch<unknown>(request.baseUrl, path, {
    method: 'POST',
    body,
    token: request.accessToken,
    timeoutMs,
    fetchImpl: (url, options) => {
      if (url !== allowedUrl || signal.aborted || !request.isCurrent()) {
        throw new Error('Local file access request expired');
      }
      const headers = new Headers(options?.headers);
      headers.set('x-acf-node-token', request.machineToken);
      return request.fetch(url, {
        ...options,
        headers,
        redirect: 'error',
        signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
      });
    },
  });
}

function inaccessibleOrFailed(status: number): EmployeeFileAccessResult {
  return { status: UNAVAILABLE_HTTP_CODES.has(status) ? 'unavailable' : 'failed' };
}

function answerOf(value: unknown): string | null {
  const answer = (value as { answer?: unknown } | null)?.answer;
  if (typeof answer !== 'string' || !answer.trim()) return null;
  return answer.trim().slice(0, 8_000);
}

export function createEmployeeFileAccessHandler() {
  let active: AbortController | null = null;
  let consoleAuthTransitions = 0;

  return {
    duringConsoleAuthTransition: async <T>(action: () => Promise<T>): Promise<T> => {
      consoleAuthTransitions += 1;
      active?.abort();
      try {
        return await action();
      } finally {
        consoleAuthTransitions -= 1;
      }
    },
    run: async (requestId: unknown, input: unknown, open: () => EmployeeFileAccessRequest | null): Promise<EmployeeFileAccessResult> => {
      if (consoleAuthTransitions || !isEmployeeFileAccessId(requestId) || active) return { status: 'unavailable' };
      const question = typeof input === 'string' ? input.trim() : '';
      if (!question || question.length > 4_000) return { status: 'failed' };
      const controller = new AbortController();
      active = controller;
      const { signal } = controller;
      const cancelTimer = setTimeout(() => controller.abort(), TICKET_LIFETIME_MS);
      cancelTimer.unref?.();
      let stopObserving: (() => void) | undefined;
      try {
        const request = open();
        if (!request) return { status: 'unavailable' };
        const isCurrent = () => !signal.aborted && request.isCurrent();
        stopObserving = request.observeInvalidation(() => controller.abort());
        if (!isCurrent()) return { status: 'unavailable' };

        const path = `/api/employee-desk/local-file-access/${requestId}`;
        const { nodeId } = request;
        const bound = await postTicket(request, `${path}/bind`, { nodeId }, signal);
        if (!isCurrent()) return { status: 'unavailable' };
        if (!bound.ok) return inaccessibleOrFailed(bound.status);
        const employeeName = employeeNameOf(bound.data);
        if (bound.status !== 200 || !employeeName) return { status: 'failed' };

        const selected = await request.pick(signal);
        if (!isCurrent()) return { status: 'unavailable' };
        const response = selected.status === 'selected'
          ? await request.confirm(employeeName, selected.file.name, signal)
          : 0;
        if (!isCurrent()) return { status: 'unavailable' };
        const decision = response === 1 ? 'approve' : 'deny';
        const expected = decision === 'approve' ? 'approved' : 'denied';
        const result = await postTicket(request, `${path}/decision`, { nodeId, decision }, signal);
        if (!isCurrent()) return { status: 'unavailable' };
        if (!result.ok) return inaccessibleOrFailed(result.status);
        const data = result.data as { state?: unknown } | undefined | null;
        if (result.status !== 200 || data?.state !== expected) return { status: 'failed' };
        if (selected.status !== 'selected') return { status: selected.status };
        if (decision === 'deny') return { status: 'denied' };

        const text = await selected.file.read(signal);
        if (!isCurrent()) return { status: 'unavailable' };
        if (!text?.trim()) return { status: 'unsupported' };
        const answered = await postTicket(request, `${path}/answer`, { nodeId, question, text }, signal, ANSWER_TIMEOUT_MS);
        if (!isCurrent()) return { status: 'unavailable' };
        if (!answered.ok) return inaccessibleOrFailed(answered.status);
        const answer = answerOf(answered.data);
        return answered.status === 200 && answer ? { status: 'answered', answer } : { status: 'failed' };
      } catch {
        return { status: signal.aborted ? 'unavailable' : 'failed' };
      } finally {
        clearTimeout(cancelTimer);
        stopObserving?.();
        active = null;
      }
    },
  };
}
