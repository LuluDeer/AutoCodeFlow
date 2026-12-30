/**
 * R90-D2: named constants for command-palette group/entry limits (R9 pattern).
 *
 * All truncation caps live here instead of scattered numeric literals so a
 * single change (or a test assertion on the exported value) is meaningful.
 */
/** Max items shown per group inside the command palette. */
export const PALETTE_MAX_PER_GROUP = 5;
/** Max total entries rendered in the palette (stable ids, common entries kept first). */
export const PALETTE_ENTRY_LIMIT = 120;
/** Max recent palette entries remembered. */
export const PALETTE_RECENT_ITEMS = 6;
/** Max capability labels rendered in an employee palette item summary. */
export const PALETTE_EMPLOYEE_CAPABILITY_SUMMARY_LIMIT = 3;
