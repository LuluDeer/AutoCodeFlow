import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import EmployeeLocalFileAccess from './EmployeeLocalFileAccess';

vi.mock('../../api/client', () => ({ client: { post: vi.fn() } }));

const SESSION_ID = '165655c3-a2b0-4071-9773-7b095a66027b';
const REQUEST_ID = '5cb3dfdf-76cb-4084-8508-e99ace339f97';
const REQUEST_PATH = `/employee-desk/local-file-access/sessions/${SESSION_ID}`;
const buttonId = 'workbench-request-employee-file-access';
const resultId = 'workbench-employee-file-access-result';
const answerId = 'workbench-employee-file-access-answer';
const toggleId = 'workbench-employee-file-access-toggle';
const questionId = 'workbench-employee-file-access-question';
const request = vi.fn();

function useBridge(bridge: unknown) {
  Object.defineProperty(window, 'workbenchApi', { value: bridge, configurable: true });
}

function renderQuestion() {
  return render(<EmployeeLocalFileAccess sessionId={SESSION_ID} kind="employee_chat" status="succeeded" />);
}

function fillQuestion() {
  fireEvent.click(screen.getByTestId(toggleId));
  fireEvent.change(screen.getByTestId(questionId), { target: { value: '  Summarize the file  ' } });
}

beforeEach(async () => {
  await setLanguage('en');
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  useAuthStore.setState({ token: 'web-fixture', refreshToken: 'refresh-fixture', user: { id: 7, username: 'test', role: 'user' } });
  useBridge({ requestEmployeeFileAccess: request.mockReset() });
  vi.mocked(client.post).mockReset().mockResolvedValue({ requestId: REQUEST_ID, expiresAt: '2026-12-11T12:00:00Z' });
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().logout();
  useBridge(undefined);
  vi.unstubAllGlobals();
});

describe('desktop employee local file questions', () => {
  it('requires the dedicated bridge and an eligible employee session', () => {
    const { rerender } = render(<EmployeeLocalFileAccess sessionId={SESSION_ID} kind="chat" status="succeeded" />);
    expect(screen.queryByTestId(buttonId)).toBeNull();
    rerender(<EmployeeLocalFileAccess sessionId={SESSION_ID} kind="employee_chat" status="failed" />);
    expect(screen.queryByTestId(buttonId)).toBeNull();
    useBridge({ pickLocalFiles: vi.fn() });
    rerender(<EmployeeLocalFileAccess sessionId={SESSION_ID} kind="employee_chat" status="running" />);
    expect(screen.queryByTestId(buttonId)).toBeNull();
  });

  it('posts only the session ID then calls the bridge with only the ticket and trimmed question', async () => {
    request.mockResolvedValue({ status: 'answered', answer: 'Model answer', text: 'Hidden file text' });
    renderQuestion();
    fillQuestion();
    fireEvent.click(screen.getByTestId(buttonId));

    expect((await screen.findByTestId(answerId)).textContent).toBe('Model answer');
    expect(screen.getByTestId(resultId).getAttribute('data-status')).toBe('answered');
    expect(client.post).toHaveBeenCalledExactlyOnceWith(REQUEST_PATH, undefined, { signal: expect.any(AbortSignal) });
    expect(request).toHaveBeenCalledExactlyOnceWith(REQUEST_ID, 'Summarize the file');
    expect(screen.queryByText('Hidden file text')).toBeNull();
  });

  it('keeps denied requests retryable with no result body', async () => {
    request.mockResolvedValue({ status: 'denied' });
    renderQuestion();
    fillQuestion();
    fireEvent.click(screen.getByTestId(buttonId));
    await waitFor(() => expect(screen.getByTestId(resultId).getAttribute('data-status')).toBe('denied'));
    expect(screen.queryByTestId(answerId)).toBeNull();
    expect((screen.getByTestId(buttonId) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the panel open during the native request and clears the question and answer on close', async () => {
    let complete = () => {};
    request.mockImplementation(() => new Promise((resolve) => {
      complete = () => resolve({ status: 'answered', answer: 'Temporary result' });
    }));
    renderQuestion();
    fillQuestion();
    const toggle = screen.getByTestId(toggleId);
    const details = toggle.closest('details');
    fireEvent.click(screen.getByTestId(buttonId));
    await waitFor(() => expect(request).toHaveBeenCalledOnce());

    fireEvent.click(toggle);
    expect(details?.open).toBe(true);
    expect((screen.getByTestId(questionId) as HTMLTextAreaElement).value).toBe('  Summarize the file  ');

    complete();
    await screen.findByTestId(answerId);
    fireEvent.click(toggle);
    expect(details?.open).toBe(false);
    expect(screen.queryByTestId(answerId)).toBeNull();
    fireEvent.click(toggle);
    expect(details?.open).toBe(true);
    expect((screen.getByTestId(questionId) as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByTestId(resultId)).toBeNull();
  });

  it('clears the response and question when the account or session changes', async () => {
    request.mockResolvedValue({ status: 'answered', answer: 'Private result for user one' });
    const { rerender } = renderQuestion();
    fillQuestion();
    fireEvent.click(screen.getByTestId(buttonId));
    await screen.findByTestId(answerId);
    act(() => useAuthStore.setState({ user: { id: 8, username: 'next', role: 'user' } }));
    expect(screen.queryByTestId(answerId)).toBeNull();
    expect((screen.getByTestId('workbench-employee-file-access-question') as HTMLTextAreaElement).value).toBe('');

    fillQuestion();
    rerender(<EmployeeLocalFileAccess sessionId={REQUEST_ID} kind="employee_chat" status="succeeded" />);
    expect((screen.getByTestId('workbench-employee-file-access-question') as HTMLTextAreaElement).value).toBe('');
  });
});
