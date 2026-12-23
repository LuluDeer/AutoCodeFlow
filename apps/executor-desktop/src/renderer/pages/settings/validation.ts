import { portRangeErrorOf } from '../config/port-range';
import { EXECUTOR_PORT } from '../../number-input';
import { validateDomainList } from './utils';

/** 返回 i18n key；null 表示通过。与视图解耦，便于 selftest 直接覆盖。 */
export function adminUrlError(raw: string): string | null {
  return raw.trim() !== '' && !/^https?:\/\//i.test(raw.trim()) ? 'cfgx.validation.url' : null;
}

export function requiredError(raw: string): string | null {
  return raw.trim() === '' ? 'cfgx.validation.required' : null;
}

export function portError(raw: string, settled: number): string | null {
  return portRangeErrorOf({ raw, settled, min: EXECUTOR_PORT.min, max: EXECUTOR_PORT.max })
    ? 'cfgx.validation.port'
    : null;
}

export function domainsError(raw: string): string | null {
  return validateDomainList(raw);
}
