import {
  GLOBAL_MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from "@nestjs/common/constants";

/**
 * AppModule provider 图的**静态解析器**（判据的内核，本身不是判据）。
 *
 * ## 为什么需要它
 *
 * 上一轮的 P0：`work-item-read.port.ts` 用 `import type` 引 `DataSource`，于是
 * `emitDecoratorMetadata` 发出的 `design:paramtypes` 里那个参数不是一个可当 token
 * 的类（`tsc` 发 `Function`，ts-jest 的 transpileModule 发 `Object`），Nest 便拿它
 * 去 provider 注册表里查 `Function` 这个名字的 provider —— 查不到 ⇒
 * `UnknownDependenciesException` ⇒ **整个 EmployeeModule 装配失败**。
 *
 * 而 `tsc --noEmit`、`eslint`、单测**都看不见**：单测里这个端口是替身（`fakePort`），
 * DI 只发生在真实 bootstrap 里。本文件把 Nest **自己的**装配语义（`Injector.resolveConstructorParams`
 * + `lookupComponentInImports`）用元数据复刻一遍，从而在不实例化任何东西、
 * 不连 PG/Redis/网络的前提下回答两个问题：
 *
 *  1. 有没有构造参数被解析成一个**不可能是 token 的值**（`Function` / `Object` / 原始类型）；
 *  2. 每个依赖 token 能不能在**它所属模块的可见范围**内找到（自己的 providers →
 *     import 进来的模块的 exports → 全局模块的 exports）。
 *
 * ## 与 Nest 源码的对应关系（`@nestjs/core` 12.x）
 *
 * - 构造参数 token：`PARAMTYPES_METADATA`（design:paramtypes）按 index 被
 *   `SELF_DECLARED_DEPS_METADATA`（`@Inject()` / `@InjectDataSource()` 写入的
 *   `{index, param}`）覆盖 —— 即 `Injector.reflectConstructorParams` 的逐字语义。
 * - 查找顺序：`lookupComponent`（本模块 providers）→ `lookupComponentInImports`
 *   （imports 递归，只有 `exports` 里有的 token 才对外可见）→ 全局模块
 *   （`bindGlobalScope` 把全局模块挂进每个模块的 imports）。
 *
 * ## 刻意不做的事
 *
 * 不实例化、不调用任何工厂、不读数据源。面板上"能装配"的结论只等价于
 * "Nest 的注入器不会在**解析**这一步抛 UnknownDependencies"，见 spec 的覆盖边界。
 */

/**
 * 框架内部由 InternalCoreModule / 全局上下文提供的 token（不来自任何业务模块的 exports）。
 *
 * 这些 provider 由 `@nestjs/core` 的 `InternalCoreModule` 直接塞进容器，不出现在任何
 * 业务模块的 `@Module()` 元数据里，静态遍历看不见 ⇒ 必须显式放行，否则全是误报。
 */
const FRAMEWORK_INTERNAL_NAMES = new Set([
  "Reflector",
  "ModuleRef",
  "ApplicationConfig",
  "ModulesContainer",
  "LazyModuleLoader",
  "HttpAdapterHost",
  "SerializedGraph",
]);

/**
 * 不可能被当作 DI token 的构造参数类型。
 *
 * 三个来源，都是 `emitDecoratorMetadata` 在"类型信息拿不到"时的产物：
 * - `import type` 引一个类 ⇒ `tsc` 发 `Function`（生产构建的形态，即本次事故）；
 * - `import type` / 接口 ⇒ 转译器退化发 `Object`（ts-jest 的形态，实测见 fixture）；
 * - 原始类型参数 ⇒ `String` / `Number` / `Boolean` / `Array` / `Symbol`。
 *
 * 这些值即使**真的**注册成 provider 也不是一个可注入的类实例，所以永远算违规。
 */
export const NON_TOKEN_PARAMTYPES: readonly unknown[] = [
  Function,
  Object,
  String,
  Number,
  Boolean,
  Array,
  Symbol,
];

export type DiToken = unknown;

export interface ProviderRecord {
  token: DiToken;
  /** 会被实例化的类（类 provider / useClass）；工厂/值/别名 provider 为 null。 */
  metatype: (new (...args: never[]) => unknown) | null;
  kind: "class" | "factory" | "value" | "alias";
  /** 工厂 provider 的 inject 列表。 */
  inject: DiToken[];
}

export interface ModuleNode {
  /** 身份键：静态模块是模块类；动态模块是 `forXxx()` 返回的那个定义对象。 */
  key: unknown;
  name: string;
  isGlobal: boolean;
  providers: Map<DiToken, ProviderRecord>;
  /** 对本模块**外部**可见的 token（含模块再导出展开后的结果）。 */
  exportedTokens: Set<DiToken>;
  imports: unknown[];
  controllers: unknown[];
}

export interface DiClassSite {
  /** 所属模块的身份键。 */
  moduleKey: unknown;
  moduleName: string;
  /** 会被实例化的类（provider 的 metatype 或 controller 类）。 */
  cls: unknown;
  role: "provider" | "controller";
}

/** 取类名（`cls` 是元数据里捞出来的任意值，不假定一定有 name）。 */
export function classNameOf(cls: unknown): string {
  const name = (cls as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : "<anonymous>";
}

export interface DiScan {
  nodes: Map<unknown, ModuleNode>;
  classes: DiClassSite[];
}

export interface DiViolation {
  moduleName: string;
  className: string;
  role: "provider" | "controller";
  index: number;
  token: DiToken;
  reason: "non-token-paramtype" | "unresolvable-token";
}

/** 展开 forwardRef / 数组，得到真实的 import 条目。 */
export function flattenEntries(entry: unknown): unknown[] {
  if (Array.isArray(entry)) return entry.flatMap(flattenEntries);
  if (entry && typeof entry === "object" && "forwardRef" in entry) {
    const forward = (entry as { forwardRef: () => unknown }).forwardRef;
    return typeof forward === "function" ? flattenEntries(forward()) : [];
  }
  return [entry];
}

function isDynamicModuleDefinition(value: unknown): value is {
  module: unknown;
  providers?: unknown[];
  imports?: unknown[];
  exports?: unknown[];
  controllers?: unknown[];
  global?: boolean;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "module" in value &&
    typeof (value as { module: unknown }).module === "function"
  );
}

function tokenOfProvider(provider: unknown): DiToken | undefined {
  if (
    typeof provider === "function" ||
    typeof provider === "string" ||
    typeof provider === "symbol"
  ) {
    return provider;
  }
  if (provider && typeof provider === "object" && "provide" in provider) {
    return (provider as { provide: DiToken }).provide;
  }
  return undefined;
}

function toProviderRecord(provider: unknown): ProviderRecord | null {
  const token = tokenOfProvider(provider);
  if (token === undefined) return null;
  if (typeof provider === "function") {
    return {
      token,
      metatype: provider as new () => unknown,
      kind: "class",
      inject: [],
    };
  }
  const record = {
    token,
    metatype: null as ProviderRecord["metatype"],
    kind: "class" as ProviderRecord["kind"],
    inject: [] as DiToken[],
  };
  if (!provider || typeof provider !== "object")
    return { ...record, kind: "value" };
  const spec = provider as {
    useClass?: unknown;
    useFactory?: unknown;
    useValue?: unknown;
    useExisting?: unknown;
    inject?: unknown[];
  };
  if (typeof spec.useClass === "function") {
    return {
      token,
      metatype: spec.useClass as new () => unknown,
      kind: "class",
      inject: [],
    };
  }
  if (typeof spec.useFactory === "function") {
    return {
      token,
      metatype: null,
      kind: "factory",
      inject: (spec.inject ?? []) as DiToken[],
    };
  }
  if (spec.useExisting !== undefined)
    return { token, metatype: null, kind: "alias", inject: [] };
  return { token, metatype: null, kind: "value", inject: [] };
}

function classMetadata<T>(key: string, cls: unknown): T[] {
  if (typeof cls !== "function") return [];
  return (Reflect.getMetadata(key, cls) as T[] | undefined) ?? [];
}

function moduleNameOf(entry: unknown): string {
  if (typeof entry === "function") return entry.name;
  if (isDynamicModuleDefinition(entry)) {
    const base = (entry.module as { name?: string }).name ?? "?";
    return base;
  }
  return "?";
}

function buildNode(entry: unknown): ModuleNode {
  const dynamic = isDynamicModuleDefinition(entry) ? entry : null;
  const moduleClass = dynamic ? dynamic.module : entry;
  // 动态模块**不是**替换类上的 @Module() 元数据，而是与之合并：@nestjs/jwt 的
  // JwtService、@nestjs/schedule 的 SchedulerOrchestrator 都写在模块类的装饰器里，
  // registerAsync()/forRoot() 只补 options/maintainer provider。只读动态定义会漏掉
  // 模块类自带的那批 provider ⇒ 误报「不可解析」。
  const providersRaw = [
    ...classMetadata<unknown>("providers", moduleClass),
    ...(dynamic ? (dynamic.providers ?? []) : []),
  ];
  const exportsRaw = [
    ...classMetadata<unknown>("exports", moduleClass),
    ...(dynamic ? (dynamic.exports ?? []) : []),
  ];
  const importsRaw = [
    ...classMetadata<unknown>("imports", moduleClass),
    ...(dynamic ? (dynamic.imports ?? []) : []),
  ];
  const controllersRaw = [
    ...classMetadata<unknown>("controllers", moduleClass),
    ...(dynamic ? (dynamic.controllers ?? []) : []),
  ];

  const providers = new Map<DiToken, ProviderRecord>();
  for (const provider of providersRaw.flatMap((p: unknown) =>
    Array.isArray(p) ? p : [p],
  )) {
    const record = toProviderRecord(provider);
    if (record) providers.set(record.token, record);
  }

  const moduleClassGlobal =
    typeof moduleClass === "function" &&
    Reflect.getMetadata(GLOBAL_MODULE_METADATA, moduleClass) === true;

  return {
    key: entry,
    name: moduleNameOf(entry),
    isGlobal: dynamic
      ? (dynamic.global ?? moduleClassGlobal)
      : moduleClassGlobal,
    providers,
    exportedTokens: new Set<DiToken>(
      exportsRaw.map(tokenOfProvider).filter((t) => t !== undefined),
    ),
    imports: flattenEntries(importsRaw),
    controllers: controllersRaw.flatMap((c: unknown) =>
      Array.isArray(c) ? c : [c],
    ),
  };
}

/**
 * 展开模块**再导出**：`exports: [SomeModule]` 让 SomeModule 的 export 面
 * 也出现在本模块的 export 面里（Nest 的 `insertExportedProviderOrModule`）。
 */
function expandReExports(nodes: Map<unknown, ModuleNode>, depth = 0): void {
  if (depth > 8) return;
  for (const node of nodes.values()) {
    for (const imported of node.imports) {
      const dep = nodes.get(imported);
      if (!dep) continue;
      if (!node.exportedTokens.has(dep.key)) continue;
      for (const token of dep.exportedTokens) node.exportedTokens.add(token);
    }
  }
}

/** 从 root 出发收集整张 provider 图（只读元数据，不实例化）。 */
export function scanAppGraph(root: unknown): DiScan {
  const nodes = new Map<unknown, ModuleNode>();
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const entry = queue.shift();
    if (entry === undefined || entry === null) continue;
    if (nodes.has(entry)) continue;
    const node = buildNode(entry);
    nodes.set(entry, node);
    for (const imported of node.imports) {
      if (!nodes.has(imported)) queue.push(imported);
    }
  }
  expandReExports(nodes);
  // 再导出展开一轮后可能新增 token，但模块集合已固定；token 传播需要迭代到收敛。
  for (let i = 0; i < 4; i += 1) expandReExports(nodes);

  const classes: DiClassSite[] = [];
  for (const node of nodes.values()) {
    for (const record of node.providers.values()) {
      if (!record.metatype) continue;
      classes.push({
        moduleKey: node.key,
        moduleName: node.name,
        cls: record.metatype,
        role: "provider",
      });
    }
    for (const controller of node.controllers) {
      if (typeof controller !== "function") continue;
      classes.push({
        moduleKey: node.key,
        moduleName: node.name,
        cls: controller,
        role: "controller",
      });
    }
  }
  return { nodes, classes };
}

/** Nest `Injector.reflectConstructorParams` 的等价实现：design:paramtypes 被 @Inject() 覆盖。 */
export function constructorTokens(cls: unknown): {
  params: DiToken[];
  explicit: Set<number>;
  optional: Set<number>;
} {
  const params = classMetadata<DiToken>(PARAMTYPES_METADATA, cls).slice();
  const selfDeclared = classMetadata<{ index: number; param: DiToken }>(
    SELF_DECLARED_DEPS_METADATA,
    cls,
  );
  const optional = new Set(classMetadata<number>(OPTIONAL_DEPS_METADATA, cls));
  const explicit = new Set<number>();
  for (const { index, param } of selfDeclared) {
    params[index] = param;
    explicit.add(index);
  }
  return { params, explicit, optional };
}

/**
 * `@Inject(forwardRef(() => X))` 的 token 是 `{ forwardRef: () => X }` 这个对象本身，
 * Nest 在 `lookupComponent` 之前会把它拆成真正的 token（并标记 `wrapper.forwardRef`）。
 * 这里同样拆到最内层，否则「循环依赖写法正确」会被误报成不可解析。
 */
export function unwrapToken(token: DiToken): DiToken {
  let current = token;
  for (let i = 0; i < 8; i += 1) {
    if (
      typeof current !== "object" ||
      current === null ||
      !("forwardRef" in current)
    )
      return current;
    const forward = (current as { forwardRef: unknown }).forwardRef;
    if (typeof forward !== "function") return current;
    current = (forward as () => DiToken)();
  }
  return current;
}

export function tokenLabel(token: DiToken): string {
  const unwrapped = unwrapToken(token);
  if (typeof unwrapped === "function")
    return unwrapped.name || "<anonymous fn>";
  if (typeof unwrapped === "symbol") return unwrapped.toString();
  if (unwrapped === undefined) return "<undefined>";
  return String(unwrapped);
}

function isNonToken(token: DiToken): boolean {
  return (
    token === undefined ||
    token === null ||
    NON_TOKEN_PARAMTYPES.includes(token)
  );
}

function isFrameworkInternal(token: DiToken): boolean {
  return (
    typeof token === "function" && FRAMEWORK_INTERNAL_NAMES.has(token.name)
  );
}

function searchImports(
  nodes: Map<unknown, ModuleNode>,
  node: ModuleNode,
  token: DiToken,
  seen: Set<unknown>,
): boolean {
  for (const imported of node.imports) {
    const dep = nodes.get(imported);
    if (!dep || seen.has(dep.key)) continue;
    seen.add(dep.key);
    if (!dep.exportedTokens.has(token)) {
      if (searchImports(nodes, dep, token, seen)) return true;
      continue;
    }
    if (dep.providers.has(token)) return true;
    if (searchImports(nodes, dep, token, seen)) return true;
  }
  return false;
}

/** 一个 token 能否从 `moduleKey` 这个模块里被注入（本模块 providers → imports exports → 全局 imports）。 */
export function canResolve(
  scan: DiScan,
  moduleKey: unknown,
  token: DiToken,
): boolean {
  const node = scan.nodes.get(moduleKey);
  if (!node) return false;
  const resolved = unwrapToken(token);
  if (node.providers.has(resolved)) return true;
  const seen = new Set<unknown>([node.key]);
  const globals = [...scan.nodes.values()].filter(
    (n) => n.isGlobal && n.key !== node.key,
  );
  const view: ModuleNode = {
    ...node,
    imports: [...node.imports, ...globals.map((g) => g.key)],
  };
  return searchImports(scan.nodes, view, resolved, seen);
}

/**
 * 判据一：构造参数被解析成不可能是 token 的值（`Function`/`Object`/原始类型/undefined）。
 *
 * 跳过 `@Optional()` 参数：Nest 对 optional 且查不到的依赖**不抛错**，注入 `undefined`
 * （`Injector.resolveSingleParam` 的 optional 分支），所以它们不构成装配失败。
 * 库里 9 处 `X | null` + `@Optional()` 全部属于这一类——本判据对 HEAD 报 0 就是靠这条
 * 语义，而不是靠白名单（见 spec 的反证用例：去掉 `@Optional()` 立刻变红）。
 */
export function findStructuralViolations(scan: DiScan): DiViolation[] {
  const violations: DiViolation[] = [];
  for (const site of scan.classes) {
    const { params, explicit, optional } = constructorTokens(site.cls);
    params.forEach((token, index) => {
      if (explicit.has(index) || optional.has(index)) return;
      if (!isNonToken(token)) return;
      violations.push({
        moduleName: site.moduleName,
        className: classNameOf(site.cls),
        role: site.role,
        index,
        token,
        reason: "non-token-paramtype",
      });
    });
  }
  return violations;
}

/**
 * 判据二：token 在 Nest 眼里查不到（等价于 bootstrap 时的 UnknownDependenciesException）。
 *
 * 跳过：非 token 值（判据一已更精确地报过）、`@Optional()` 参数、框架内部 token。
 */
export function findUnresolvableDependencies(scan: DiScan): DiViolation[] {
  const violations: DiViolation[] = [];
  for (const site of scan.classes) {
    const { params, optional } = constructorTokens(site.cls);
    params.forEach((token, index) => {
      if (
        isNonToken(token) ||
        optional.has(index) ||
        isFrameworkInternal(token)
      )
        return;
      if (canResolve(scan, site.moduleKey, token)) return;
      violations.push({
        moduleName: site.moduleName,
        className: classNameOf(site.cls),
        role: site.role,
        index,
        token,
        reason: "unresolvable-token",
      });
    });
  }
  return violations;
}

export function formatViolations(violations: DiViolation[]): string[] {
  return violations.map(
    (v) =>
      `[${v.moduleName}] ${v.role} ${v.className} 第 ${v.index} 个构造参数 = ${tokenLabel(v.token)}（${v.reason}）`,
  );
}
