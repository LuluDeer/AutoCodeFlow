import type { components } from '../types/generated/api-types';

type EmployeeFileAccessFailure = 'denied' | 'cancelled' | 'unavailable' | 'failed' | 'unsupported';
export type EmployeeFileAccessResult =
  | ({ status: 'answered' } & components['schemas']['EmployeeLocalFileAnswerResponseDto'])
  | { status: EmployeeFileAccessFailure };

/** Project only the bounded model answer or an expected terminal status. */
export function normalizeEmployeeFileAccessResult(value: unknown): EmployeeFileAccessResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'failed' };
  const { status, answer } = value as { status?: unknown; answer?: unknown };
  switch (status) {
    case 'answered':
      return typeof answer === 'string' && answer.trim() && answer.length <= 8_000
        ? { status: 'answered', answer }
        : { status: 'failed' };
    case 'denied':
    case 'cancelled':
    case 'unavailable':
    case 'unsupported':
      return { status };
    default:
      return { status: 'failed' };
  }
}
