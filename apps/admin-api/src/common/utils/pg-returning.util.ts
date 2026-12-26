/**
 * TypeORM's PostgreSQL driver (`PostgresQueryRunner.query`) returns
 * `[rows, affectedCount]` for `UPDATE ... RETURNING` and `DELETE ... RETURNING`
 * statements, whereas `SELECT` and `INSERT ... RETURNING` return `rows[]`
 * directly (and unit-test mocks may return either shape).
 *
 * Normalizes both `[rows, count]` and `rows[]` into a flat typed row array so
 * callers never accidentally treat `[[], 0]` as truthy/non-empty (`length === 2`).
 */
export function unwrapPgReturningRows<T>(raw: unknown): T[] {
  return Array.isArray(raw) && Array.isArray(raw[0])
    ? (raw[0] as T[])
    : Array.isArray(raw)
      ? (raw as T[])
      : [];
}
