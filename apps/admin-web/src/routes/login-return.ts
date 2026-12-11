import { employeeWorkbenchHash, parseEmployeeIdFromHash } from './workbench-employee-link';

const SSO_EMPLOYEE_RETURN_KEY = 'autoflow.sso.employee-return';

export function workbenchEmployeeReturnPath({ pathname, hash }: {
  pathname: string;
  hash: string;
}): string | null {
  if (!/^\/workbench\/*$/i.test(pathname)) return null;
  const employeeId = parseEmployeeIdFromHash(hash);
  // Keep the employee target through login without forwarding unrelated query or fragment data.
  return employeeId === undefined ? null : `/workbench${employeeWorkbenchHash(employeeId ?? '')}`;
}

export function loginPath(redirect: string | null = null, reason?: 'expired'): string {
  const params = new URLSearchParams();
  if (redirect) params.set('redirect', redirect);
  if (reason) params.set('reason', reason);
  return params.size ? `/login?${params}` : '/login';
}

// URL parsing checks the actual origin, including browser normalization of backslashes.
function sameOriginPath(raw: string | null): URL | null {
  if (!raw?.startsWith('/')) return null;
  try {
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin ? url : null;
  } catch {
    return null;
  }
}

export function readLoginRedirect(search: string): string | null {
  const redirect = new URLSearchParams(search).get('redirect');
  return sameOriginPath(redirect) ? redirect : null;
}

export function saveSsoEmployeeReturn(redirect: string | null): void {
  try {
    const url = sameOriginPath(redirect);
    const destination = url && workbenchEmployeeReturnPath(url);
    if (destination) window.sessionStorage.setItem(SSO_EMPLOYEE_RETURN_KEY, destination);
    else window.sessionStorage.removeItem(SSO_EMPLOYEE_RETURN_KEY);
  } catch {
    // SSO still works when the browser restricts session storage.
  }
}

export function takeSsoEmployeeReturn(): string | null {
  try {
    const raw = window.sessionStorage.getItem(SSO_EMPLOYEE_RETURN_KEY);
    window.sessionStorage.removeItem(SSO_EMPLOYEE_RETURN_KEY);
    const url = sameOriginPath(raw);
    return url && workbenchEmployeeReturnPath(url);
  } catch {
    return null;
  }
}
