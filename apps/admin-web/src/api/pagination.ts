import i18n from '../i18n';

/**
 * R23/task-93：统一分页响应解析器。
 *
 * `client` 只把 JSON body 原样返回，`client.get<PageResult<T>>()` 是纯编译期
 * 断言。后端契约漂移/网关把 200 响成 `{}`、`null` 或字段类型错位时，读侧
 * 的 `items ?? []` 会把「读坏了」静默翻译成「真的 0 条」——R22 在 tasks 域
 * 修过一次，本文件把同一道运行时校验收口成所有 api 模块共用的单一实现。
 *
 * 支持三种信封：
 *   · page      —— `{items, total, page?, pageSize?, totalPages?}`（标准分页）
 *   · cursor    —— `{items, nextCursor?}`（keyset；`nextCursor` 三态：
 *                  键缺失 = OFFSET 路径，string = 下一页，null = 末页）
 *   · collection—— `{items, total?: number | null}`（带「总数未知」降级语义的
 *                  列表读面；items 仍必须是数组）
 *
 * 不合规一律抛 `PaginationResponseError`，message 含**模块名 + 字段 + 期望 +
 * 实际类型**；绝不返回空数组兜底。
 */

export type ItemsKey = 'items' | 'list' | 'data';

export interface ParseContext {
  /** 调用点标识，例如 `users.list` / `inbox.deployments`。 */
  module: string;
  /** 可选端点，仅用于排障时定位；不改变校验口径。 */
  endpoint?: string;
}

export interface PageEnvelope<T> {
  items: T[];
  total: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  nextCursor?: string | null;
  [key: string]: unknown;
}

export interface CursorEnvelope<T> {
  items: T[];
  nextCursor?: string | null;
  total?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  [key: string]: unknown;
}

export interface CollectionEnvelope<T> {
  items: T[];
  total?: number | null;
  [key: string]: unknown;
}

export interface PageParseOptions {
  /** 依次尝试的 items 字段；默认 `['items']`。兼容 users 的 `list` 与 deployments 的 `data`。 */
  itemsKeys?: ItemsKey[];
  /**
   * **仅限已文档化的降级读面**：`items` 缺失/null 时返回 `[]` 而不是抛错。
   * 目前只有 `executorPackages.listLatest` 用它——它是安装向导的固定切片，
   * 既有契约明确要求「向导按『无可用包』降级，不阻断安装流程」
   * （`executor-packages-keyset-api.test.ts` 的 describe 标题就叫
   * 「listLatest：安装向导的固定切片，逐字节不变」）。
   * **不要**给分页列表端点打开这个开关：那正是 R22/R23 在治的「静默假空态」。
   */
  lenientItems?: boolean;
}

/** 把任意值描述成人能读的「实际类型」，用于错误上下文。 */
export function describeActualType(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return typeof value;
}

export class PaginationResponseError extends Error {
  readonly moduleName: string;
  readonly field: string;
  readonly expected: string;
  readonly actualType: string;

  constructor(moduleName: string, field: string, expected: string, actual: unknown) {
    const actualType = describeActualType(actual);
    super(
      i18n.t('pagination.invalidResponse', {
        module: moduleName,
        field,
        expected,
        actual: actualType,
      }),
    );
    this.name = 'PaginationResponseError';
    this.moduleName = moduleName;
    this.field = field;
    this.expected = expected;
    this.actualType = actualType;
  }
}

function asRecord(input: unknown, context: ParseContext): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new PaginationResponseError(context.module, '$', 'object', input);
  }
  return input as Record<string, unknown>;
}

function extractItems<T>(
  record: Record<string, unknown>,
  context: ParseContext,
  itemsKeys: ItemsKey[],
): T[] {
  for (const key of itemsKeys) {
    const value = record[key];
    // 键存在（哪怕值是 null/对象）就必须由这个字段负责：不能跳过它去
    // 读别的别名，否则 `{items: null, list: []}` 会把坏字段静默洗白。
    if (value !== undefined) {
      if (!Array.isArray(value)) {
        throw new PaginationResponseError(context.module, key, 'array', value);
      }
      return value as T[];
    }
  }
  const field = itemsKeys[0] ?? 'items';
  throw new PaginationResponseError(context.module, field, 'array', undefined);
}

/** 宽松取 items：仅 `lenientItems` 用（见 PageParseOptions.lenientItems 的约束）。 */
function extractItemsLenient<T>(record: Record<string, unknown>, keys: ItemsKey[]): T[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

function assertNonNegativeInteger(
  record: Record<string, unknown>,
  field: string,
  context: ParseContext,
): number | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new PaginationResponseError(context.module, field, 'non-negative integer', value);
  }
  return value;
}

function assertPositiveIntegerIfPresent(
  record: Record<string, unknown>,
  field: string,
  context: ParseContext,
): void {
  const value = record[field];
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new PaginationResponseError(context.module, field, 'positive integer', value);
  }
}

function assertNextCursorIfPresent(record: Record<string, unknown>, context: ParseContext): void {
  const value = record.nextCursor;
  if (value === undefined) return;
  if (value !== null && typeof value !== 'string') {
    throw new PaginationResponseError(context.module, 'nextCursor', 'string | null | undefined', value);
  }
}

function assertPageMeta(record: Record<string, unknown>, context: ParseContext): void {
  assertPositiveIntegerIfPresent(record, 'page', context);
  assertPositiveIntegerIfPresent(record, 'pageSize', context);
  assertNonNegativeInteger(record, 'totalPages', context);
  assertNextCursorIfPresent(record, context);
}

/** page 分页：`{items,total,page?,pageSize?,totalPages?}`。 */
export function parsePageResponse<T>(
  input: unknown,
  context: ParseContext,
  options: PageParseOptions = {},
): PageEnvelope<T> {
  const record = asRecord(input, context);
  const items = options.lenientItems
    ? extractItemsLenient<T>(record, options.itemsKeys ?? ['items'])
    : extractItems<T>(record, context, options.itemsKeys ?? ['items']);
  const total = assertNonNegativeInteger(record, 'total', context);
  if (total === undefined) {
    throw new PaginationResponseError(context.module, 'total', 'non-negative integer', undefined);
  }
  assertPageMeta(record, context);
  return { ...record, items, total };
}

/** 游标分页：`{items,nextCursor?}`；`nextCursor` 只接受 string / null / 缺失。 */
export function parseCursorResponse<T>(
  input: unknown,
  context: ParseContext,
  options: Pick<PageParseOptions, 'itemsKeys'> = {},
): CursorEnvelope<T> {
  const record = asRecord(input, context);
  const items = extractItems<T>(record, context, options.itemsKeys ?? ['items']);
  assertNextCursorIfPresent(record, context);
  assertPageMeta(record, context);
  assertNonNegativeInteger(record, 'total', context);
  return { ...record, items };
}

/**
 * 带「总数未知」降级语义的列表：items 必须是数组；total 缺失或 null 合法，
 * 出现时必须是 non-negative integer。用于 pending-approvals / SOP 澄清等
 * 明确区分「0」与「读不到」的读面。
 */
export function parseCollectionResponse<T>(
  input: unknown,
  context: ParseContext,
  options: Pick<PageParseOptions, 'itemsKeys'> = {},
): CollectionEnvelope<T> {
  const record = asRecord(input, context);
  const items = extractItems<T>(record, context, options.itemsKeys ?? ['items']);
  const total = record.total;
  if (total !== undefined && total !== null) {
    assertNonNegativeInteger(record, 'total', context);
  }
  return { ...record, items };
}
