import { AppModule } from "../../app.module";
import {
  canResolve,
  classNameOf,
  constructorTokens,
  findStructuralViolations,
  findUnresolvableDependencies,
  formatViolations,
  scanAppGraph,
  tokenLabel,
  type DiScan,
} from "./app-module-di-graph.checker";
import {
  ExplicitTokenFixture,
  ImportTypePortFixture,
  OptionalImportTypeFixture,
} from "./fixtures/di-graph.import-type.fixture";
import {
  ExportedInnerModule,
  HealthyConsumerModule,
  InnerService,
  LeakyConsumerModule,
} from "./fixtures/di-graph.exports.fixture";

/**
 * 判据：**Nest 能不能把 AppModule 的 provider 图解析出来**（P0 补丁，2026-12）。
 *
 * ## 要挡的是什么
 *
 * `work-item-read.port.ts` 用 `import type` 引 `DataSource`，构造参数又没有 `@Inject`：
 * `emitDecoratorMetadata` 发不出可当 token 的值 ⇒ Nest 拿 `Function` 当 token 去查
 * provider ⇒ `UnknownDependenciesException` ⇒ **整个 EmployeeModule 装配失败**。
 *
 * 而 `tsc --noEmit`、`eslint`、单测**全都看不见**：单测里这个端口是替身，
 * DI 只发生在真实 bootstrap。于是需要一个在 CI 里跑、且不需要真 PG / 真 Redis /
 * 真网络的判据。
 *
 * ## 为什么是"静态复刻注入器"而不是"真启动一次"
 *
 * 试过 `Test.createTestingModule({ imports: [AppModule] })` + 把
 * `TypeOrmModule` 的 `DataSource` 和 `BullModule` 的 queue/shared-config 全换成不连库的替身
 * （替身字段与工厂依赖已摸清，`forFeature` 的仓储也跟着替身走）。实测**不成立**：
 * 230 个模块只有 33 个完成 provider 实例化、`loadInstance` 计数在 1060 处持平，
 * 且 `process._getActiveHandles()` 里**没有任何 socket**（只有 jest 自己的管道）——
 * 不是连库超时，是 Nest 12 的 loader 在这张图上死等。把每个 service 都替身到"构造函数不碰
 * 任何东西"是另一座维护山，且那样一来判据证明的是"替身能装配"，不是"生产能装配"。
 *
 * 所以本判据**不实例化任何东西**，只读元数据，复刻 Nest 自己的两条规则：
 *   1. 构造参数 token = `design:paramtypes` 被 `self:paramtypes`（`@Inject()`）覆盖；
 *   2. token 必须在「本模块 providers → import 进来的模块 exports → 全局模块 imports」
 *      里找得到（`Injector.lookupComponent` / `lookupComponentInImports` 的语义）。
 *
 * 两条判据合起来等价于"Nest 解析这张图不会抛 UnknownDependencies"，且**毫秒级**。
 *
 * ## 覆盖边界（重要）
 *
 * 覆盖：provider/controller 构造参数的 token 形状与可见性；`@Optional()` 语义；
 *       `forwardRef` 循环依赖写法；动态模块（`forFeature`/`registerQueue`/`registerAsync`）
 *       与模块类 `@Module()` 元数据的合并。
 * 不覆盖：只在**实例化/生命周期**暴露的失败——`onModuleInit` 里炸、provider scope
 *       （REQUEST/TRANSIENT/DURABLE）配错、运行期才发现的循环依赖、`LazyModuleLoader`
 *       动态加载的模块、工厂 provider `inject` 之外的自定义 `Scope` 行为、以及
 *       "provider 能解析但构造时依赖的外部资源不可达"。
 */

jest.setTimeout(60_000);

describe("AppModule provider 图（静态解析，零 PG/Redis/网络）", () => {
  let scan: DiScan;

  beforeAll(() => {
    scan = scanAppGraph(AppModule);
  });

  it("判据一：没有任何构造参数被解析成不能当 token 的值", () => {
    const violations = findStructuralViolations(scan);
    expect(formatViolations(violations)).toEqual([]);
  });

  it("判据二：每个依赖 token 都在它所属模块的可见范围内", () => {
    const violations = findUnresolvableDependencies(scan);
    expect(formatViolations(violations)).toEqual([]);
  });

  it("判据真的在扫东西（防扫描面静默塌陷）", () => {
    // 下限是实测值（227 模块 / 498 类）的约 8 折，只用来防"元数据取空 ⇒ 判据空跑变绿"，
    // 不是精确基线：模块拆分/合并让这两个数变小是正常的，塌到几百以下才是问题。
    expect(scan.nodes.size).toBeGreaterThan(180);
    expect(scan.classes.length).toBeGreaterThan(400);
    // 上一轮 P0 的现场必须真的在视野里，否则这条判据对那个回归无效。
    const names = scan.classes.map((site) => classNameOf(site.cls));
    expect(names).toContain("WorkItemReadPortAdapter");
    expect(
      scan.classes.some((site) => site.moduleName === "EmployeeModule"),
    ).toBe(true);
  });

  it("没有任何模块把 Function/Object 注册成 provider（防用注册表把这类违规糊掉）", () => {
    // 判据一的前提是"Non-token 值查不到对应 provider"。如果有人图省事写
    // { provide: Function, useValue: ... } 把全局构造器注册进容器，违规**看起来**
    // 消失了，但那是把一切 import type 参数都注入同一坨东西——比报错更糟。
    // 这条把那个"糊法"钉死。
    const registered = [...scan.nodes.values()]
      .flatMap((node) => [...node.providers.keys()])
      .map(tokenLabel);
    expect(registered).not.toContain("Function");
    expect(registered).not.toContain("Object");
  });
});

describe("判据自证：能失败（反证用例）", () => {
  it("import type + 无 @Inject 的 provider ⇒ 判据一报红（上一轮 P0 的逐字形态）", () => {
    const victim = scanAppGraph(fakeModuleClass([ImportTypePortFixture]));
    const violations = findStructuralViolations(victim);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      className: "ImportTypePortFixture",
      index: 0,
      reason: "non-token-paramtype",
    });
    // ts-jest（transpileModule）这里发的是 Object；tsc 生产构建发的是 Function。
    // 两者都在判据的拦截集合里，所以换编译路径不影响结论。
    expect([Object, Function]).toContain(violations[0].token);
  });

  it("同一形态配显式 @Inject ⇒ 判据一放行（防误报）", () => {
    const healthy = scanAppGraph(fakeModuleClass([ExplicitTokenFixture]));
    expect(formatViolations(findStructuralViolations(healthy))).toEqual([]);
    // 显式 token 真的被读到了（否则"放行"可能只是没扫到）
    const tokens = constructorTokens(ExplicitTokenFixture);
    expect(tokens.explicit.has(0)).toBe(true);
    expect(tokens.params[0]).toBe("DATA_SOURCE");
  });

  it("@Optional() 的 import type 参数 ⇒ 判据一不报（Nest 对 optional 查不到不抛错）", () => {
    const optional = scanAppGraph(fakeModuleClass([OptionalImportTypeFixture]));
    expect(formatViolations(findStructuralViolations(optional))).toEqual([]);
  });

  it("provider 存在但没 export ⇒ 判据二报红；同一个 provider 导出后 ⇒ 放行", () => {
    const leaky = scanAppGraph(LeakyConsumerModule);
    const violations = findUnresolvableDependencies(leaky);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      className: "NeedsInnerDep",
      index: 0,
      reason: "unresolvable-token",
    });
    expect(violations[0].token).toBe(InnerService);
    // 正面对照：同一组类，只把 InnerService 加进 exports，判据立刻放行
    const healthy = scanAppGraph(HealthyConsumerModule);
    expect(formatViolations(findUnresolvableDependencies(healthy))).toEqual([]);
    expect(canResolve(healthy, ExportedInnerModule, InnerService)).toBe(true);
  });
});

/** 造一个只含给定 providers 的模块类（不落盘，避免夹具污染 src 扫描面）。 */
function fakeModuleClass(providers: unknown[]): unknown {
  class SyntheticModule {}
  Reflect.defineMetadata("providers", providers, SyntheticModule);
  Reflect.defineMetadata("imports", [], SyntheticModule);
  Reflect.defineMetadata("controllers", [], SyntheticModule);
  Reflect.defineMetadata("exports", [], SyntheticModule);
  return SyntheticModule;
}
