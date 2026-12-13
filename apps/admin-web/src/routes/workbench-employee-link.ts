const HASH_PREFIX = '#workbench?';
const EMPLOYEE_PARAM = 'employeeId';
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A missing target is undefined. A malformed or ambiguous target is null. */
export function parseEmployeeIdFromHash(hash: string): string | null | undefined {
  if (!hash.startsWith(HASH_PREFIX)) return undefined;
  const [id, ...extra] = new URLSearchParams(hash.slice(HASH_PREFIX.length)).getAll(EMPLOYEE_PARAM);
  if (id === undefined) return undefined;
  return extra.length === 0 && UUID_SHAPE.test(id) ? id.toLowerCase() : null;
}

export function employeeWorkbenchHash(employeeId: string): string {
  return `${HASH_PREFIX}${new URLSearchParams({ [EMPLOYEE_PARAM]: employeeId })}`;
}
