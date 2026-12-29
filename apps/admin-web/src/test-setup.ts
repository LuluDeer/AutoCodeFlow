import { vi, afterEach, afterAll } from 'vitest';
// ⚠️ configure 必须从 '@testing-library/react' 入口拿（TINFRA-1，2026-10-25）：
// forks 池下 setup 文件与测试文件走两条模块管线，从 '@testing-library/dom'
// 入口 configure 会加载出与测试侧不同的另一份 dom 实例，全局 10s 从未生效
// （探针实证：setup 侧 = 10000、测试侧 = 1000）。react 入口 re-export 的
// configure 操作的正是测试侧同一实例（162 处测试导入全部经 react 入口）。
// 守卫用例 src/__tests__/test-infra-async-timeout.test.ts 钉住该值。
import { configure, act } from '@testing-library/react';
// 浮空 promise 拒绝的**分类上报**（2026-10-27 实施轮 #9）：
// vite.config.ts 的 dangerouslyIgnoreUnhandledErrors 是全域豁免（起因是 React+jsdom
// teardown 竞态），它同时把真缺陷的浮空拒绝一起无视了。这里按特征分流：
// 已知 teardown 竞态静默，其余一律以 '[ACF][unhandledRejection]' 前缀大声打日志
// （不改 pass/fail，但让真回归在 CI 日志里可检索）。分类器与判定边界见
// src/test-support/unhandled-rejection.ts 及其用例。
import { drainUnexpectedRejections, installUnhandledRejectionReporter } from './test-support/unhandled-rejection';
// F1：测试侧全量词条注册（生产不进图），见下方「界面语言统一钉为 zh」段。
import { registerFullDictionary } from './i18n/register-full-dictionary';
import { setLanguage } from './i18n';

installUnhandledRejectionReporter();

// ── waitFor 默认预算统一（O-2，测试体系审计 2026-09-18）──────────────
// 全量跑（95 文件 jsdom + antd 重型页面 + coverage 仪器化）时，transform/
// import 累计数百秒，首轮渲染用例在空闲机 0.3~2s、并发/仪器化下远超 1s。
// 实测三处证据（同一 HEAD）：
//   * vitest 默认 testTimeout=5s → 空闲 2 红 / 中等负载 14 红 / 高负载 31 红；
//   * 抬至 30s 后 83/83、725/725 全绿；
//   * coverage 仪器化重跑：task-list-deep / task-template-prefill /
//     task-form-ui06 的 waitFor（默认 1s）与 15s 硬编码预算先后超时。
// 本文件统一两套 waitFor 的默认预算到 10s：
//   ① vi.waitFor（vitest 自带，默认 1000ms 且不可配置）——包装为默认 10s，
//      显式传入 timeout 的调用保持原样（...options 在后，显式值覆盖默认值）；
//   ② @testing-library/dom 的 waitFor（默认 1000ms）——configure 全局生效。
// 负向用例（断言"永不发生"）请用 queryBy* + expect 直断，勿依赖 waitFor
// 快速抛错；确需快速失败的 waitFor 应显式传小 timeout。
const originalWaitFor = vi.waitFor;
// vitest 的 waitFor 第二参是 `number | WaitForOptions | undefined`：number 是
// 「整体 timeout」简写形态，不可展开（直接 spread 会触发 TS2698）。这里先按
// 形态归一为对象，再套用 10s 默认 timeout——显式传参（含 number 简写）照旧生效。
type WaitForOptionsArg = Parameters<typeof originalWaitFor>[1];
type WaitForOptionsObj = Exclude<WaitForOptionsArg, number | undefined>;
vi.waitFor = ((callback: () => unknown, options?: WaitForOptionsArg) => {
  const merged: WaitForOptionsObj =
    typeof options === 'number' ? { timeout: options } : { timeout: 10_000, ...options };
  return originalWaitFor(callback, merged);
}) as typeof vi.waitFor;

configure({ asyncUtilTimeout: 10_000 });

// ── 界面语言统一钉为 zh（LANG-DEFAULT，本轮）──────────────────────────
// 背景：`detectLanguage()`（src/i18n/index.ts）的默认语言已按产品要求改为
// **优先跟随浏览器语言、其次默认英文**。而 jsdom 的 `navigator.language` 是
// `en-US`、且 localStorage 为空，于是测试进程会判定成 **英文**——但本仓绝大多数
// 用例断言的是**中文**文案（它们写于「默认中文」的年代，如
// task-detail-maintenance / app-deployment-* 等 119 个文件）。
//
// 为什么在 setup 里统一钉、而不是逐个测试文件加 `setLanguage('zh')`：
//   · 这是**环境**属性（"测试进程跑在中文界面下"），不是某个用例的语义；
//     逐个加会有 119 处重复，且新增用例极易忘记而再次大面积变红；
//   · 与上方 matchMedia 桩同款理由——在 jsdom 就绪后**单点**建立确定的基线。
//
// 需要在英文界面下断言文案的用例（i18n-infra / shortcut-help-modal /
// error-code-i18n 等）自行调用 `await setLanguage('en')` 覆盖本基线，行为不变。
//
// ⚠️ 必须做存在性判断：本 setup 是**全局**的，而个别测试文件带
// `// @vitest-environment node`（如 first-paint-no-unused-vendor.test.ts），
// 那种环境下没有 localStorage——直接调用会以
// `ReferenceError: localStorage is not defined` 让该套件**整个无法加载**
// （no tests，而非 skip）。node 环境下没有 localStorage 也就不存在
// detectLanguage 的持久化分支，故跳过本基线是正确的。
if (typeof localStorage !== 'undefined') {
  localStorage.setItem('autoflow-lang', 'zh');
  // F1（web-perf 2026-12-01，P0）：生产构建把词条按路由拆成 33 个单元、entry 只同步
  // 注册 `shell`；测试侧要「进进程就有全量字典」（本仓上千个组件级用例直接渲染页面
  // 并断言中文文案，既不走路由也不经过 RouteI18nGate）。全量注册放进单独的
  // `i18n/register-full-dictionary`，**只**由本文件调用——任何生产模块都不引用它，
  // 否则全量 barrel 会重新挂回 entry 静态图（首屏 modulepreload 24→57 条）。
  registerFullDictionary();
  // 上面这句会触发 `i18n/index` 的模块求值（init 在求值期同步跑），而那一行
  // localStorage.setItem 在 import 提升之后才执行——所以 detectLanguage 此刻判成
  // en（jsdom 的 navigator.language=en-US）。这里把语言拉回 zh 基线；需要在英文界面
  // 下断言的用例仍按原约定自行 `await setLanguage('en')`。
  void setLanguage('zh');
}

// ── matchMedia 统一桩（R12：149 处测试文件顶层 `if (!window.matchMedia)`
//    在 forks 池 + coverage 仪器化下存在「模块加载先于 jsdom 就绪」的窗口期，
//    第十轮 admin-web-build 的 Unhandled ReferenceError: window is not defined
//    即此模式命中。setup 在 jsdom 环境就绪后执行，window 恒存在，故统一在此
//    建立桩，测试文件无需再在模块顶层碰 window。──
// jsdom 31 起已原生实现 matchMedia，且默认视口 1024px ⇒ `(max-width:1439px)`
// 返回 true，把所有「桌面列宽 / 非紧凑档」用例悄悄切进紧凑列；其 MediaQueryList
// 在部分环境下还缺 addEventListener。因此这里**无条件覆盖**（不再 `if (!window.matchMedia)`）
// 为确定性的桌面基线（所有媒体查询 matches=false），需要紧凑/窄屏的用例自行
// vi.stubGlobal('matchMedia', ...) 覆盖本基线。
if (typeof window !== 'undefined') {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// ── ResizeObserver 统一桩（2026-12-28）：工作台/命令面板等组件在挂载时
//    构造 ResizeObserver 以跟踪容器尺寸；jsdom 不实现该 API，导致使用这些
//    组件（ActivationStatsPage 等）的 20+ 个 vitest 用例在 render 阶段抛
//    `ReferenceError: ResizeObserver is not defined`、断言找不到元素。
//    注意**不能**是纯 no-op：WorkbenchShell.useContainerWidth 一旦检测到
//    ResizeObserver 就改走 observer 分支、不再监听 window resize，而 R30
//    布局单测是通过 `window.dispatchEvent(new Event('resize'))` 模拟容器变化
//    的（pure no-op 会让 `resizeContainer()` 失效，2 条三栏算术用例红）。
//    因此这个桩把 window resize 桥接给所有已 observe 的目标：一次性读
//    getBoundingClientRect（测试自己 mock），不伪造额外尺寸信号。
if (typeof globalThis !== 'undefined' && !globalThis.ResizeObserver) {
  const roInstances = new Set<{ cb: ResizeObserverCallback; targets: Element[] }>();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => {
      for (const inst of roInstances) {
        if (!inst.targets.length) continue;
        const entries = inst.targets.map(
          (target) => ({ target, contentRect: target.getBoundingClientRect() }) as ResizeObserverEntry,
        );
        inst.cb(entries, inst as unknown as ResizeObserver);
      }
    });
  }
  globalThis.ResizeObserver = class {
    private readonly inst: { cb: ResizeObserverCallback; targets: Element[] };
    constructor(cb: ResizeObserverCallback) {
      this.inst = { cb, targets: [] };
      roInstances.add(this.inst);
    }
    observe(target: Element) {
      if (!this.inst.targets.includes(target)) this.inst.targets.push(target);
    }
    unobserve(target: Element) {
      this.inst.targets = this.inst.targets.filter((t) => t !== target);
    }
    disconnect() {
      this.inst.targets = [];
      roInstances.delete(this.inst);
    }
  } as unknown as typeof globalThis.ResizeObserver;
}

// ── F-21（UIAUDIT P3）：setImmediate 队列排空 ────────────────────────────
// react-dom 的 scheduler 还有一条 Immediate（setImmediate → performWorkUntilDeadline）
// 派发路径（并发渲染的分片续排走它）。它不受下面的 setTimeout/act flush 约束，
// 泄漏到 jsdom teardown 后访问已删除的 window 即抛
// 「ReferenceError: window is not defined」（2026-10-25 全量基线 9 处 unhandled，
// 命中文件随负载浮动：api-keys-settings / security-settings / task-form-ui06 …）。
// 包裹（计数器 + teardown 伪影吞除）在 test-setup-scheduler-guard.ts——
// scheduler 在模块加载时捕获 setImmediate，包裹必须先于任何 react-dom
// import 执行（零 import 的独立 setup 文件），见该文件头注。这里只做
// afterEach 的队列排空：连续 5 个宏任务拍零新增才放行（act 的收尾 flush
// 会续排新的 Immediate，固定轮数只能缩小窗口不能归零）；guard 上限防
// 病态死循环（等价现状：残留即报 unhandled）。

// ── React 并发渲染残留 flush（R12：第十/十一轮 admin-web-build 的
//    Unhandled ReferenceError: window is not defined 源于 react-dom
//    scheduler 的宏任务（MessageChannel）在测试文件结束、jsdom teardown
//    后才执行——prepareForCommit → getActiveElementDeep 访问已销毁的
//    window。CI 高负载（transform/import 数百秒、coverage 仪器化）下
//    React 并发根节点的未完成渲染更容易拖到 teardown 后。这里在每个测试
//    结束后显式排空宏任务队列 + flush React 更新，使 teardown 时无残留
//    scheduler 工作。──
afterEach(async () => {
  // 排空宏任务队列：React 的 concurrent commit 是多轮 MessageChannel 派发，
  // 单轮 setTimeout(0) 可能只执行完一轮 workLoop。这里连排多轮，确保
  // pending 的 commit/effect 链完全落地后才让 vitest 进入 jsdom teardown。
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  // 再 flush 一轮 React 更新（act 包裹的同步+微任务部分）。
  await act(async () => {});
  // F-21：排空 setImmediate 队列至**确认空**（见上方计数器注释）。
  // yield 自身走 raw immediate——被排空的回调经 wrapped 计数后执行，depth.n
  // 归零即收敛。
  const depth = (globalThis as unknown as { __acfImmediateDepth?: { n: number } }).__acfImmediateDepth;
  const rawSetImmediate = (globalThis as unknown as { __acfRawSetImmediate?: typeof setImmediate }).__acfRawSetImmediate;
  if (depth && rawSetImmediate) {
    // 「队列空」需要连续干净拍确认：depth.n 归零后仍可能有挂着的微任务链
    // （react-query 通知/abort 延续）在 afterEach 返回后的微任务检查点里
    // 继续排 Immediate——那些发生在本 hook 返回之后、teardown 之前。
    // 连续 5 个宏任务拍零新增才放行；guard 防病态轮询死循环。
    let cleanTurns = 0;
    let guard = 0;
    while (cleanTurns < 5 && guard < 200) {
      await new Promise<void>((resolve) => rawSetImmediate(resolve));
      cleanTurns = depth.n === 0 ? cleanTurns + 1 : 0;
      guard += 1;
    }
  }
  // R98（B1）：本用例期间若出现「非已知 teardown 竞态」的浮空拒绝 ⇒ **让它红**。
  //
  // 为什么在这里收割：`unhandledRejection` 在 Node 里要等微任务检查点才派发，
  // 可能晚于用例体；afterEach 是「仍能确定归属」的最后一站。
  // teardown 竞态已由分类器（KNOWN_TEARDOWN_SIGNATURES）过滤，故不会重开随机红。
  const floats = drainUnexpectedRejections();
  if (floats.length > 0) {
    const detail = floats
      .map((r) => (r instanceof Error ? `${r.name}: ${r.message}` : String(r)))
      .join(" | ");
    throw new Error(
      `[ACF][unhandledRejection] 本用例期间出现 ${floats.length} 条浮空 rejection（未 await/catch）：${detail}` +
        ` —— 请在该调用点消费 rejection（例：try/catch 或 .catch(() => {})），不要加 retry 或放宽断言。`,
    );
  }
});

// ── R102（C1）：收窄「最后一个 afterEach → 文件 hook 结束」这段窗口 ──────────
//
// R98-B1 的归属粒度是 **test**（afterEach 收割）⇒ 拒绝若派发在最后一个 afterEach
// 之后，就没有 test 可归属，只能落到进程级 unhandled error，被
// `dangerouslyIgnoreUnhandledErrors` 吞掉。R101 实测该窗口在**当前全量里是 0 文件**
// （正对照确认钩子真在跑）⇒ 收窄成本为零。
//
// **能力边界（不要误读）**：这里覆盖的只是「最后一个 afterEach → 文件 hook 结束」。
// 真正的 jsdom 环境 teardown 发生在**所有 hook 之后**，那里的拒绝**任何 test 级钩子
// 都抓不到** ⇒ C1 是**收窄窗口**，不是让 `dangerouslyIgnoreUnhandledErrors` 退役。
//
// **不会误伤已知竞态**：分类器（`KNOWN_TEARDOWN_SIGNATURES`）在**入列前**就把已知
// teardown 签名过滤掉了 ⇒ 本 afterAll 只可能看到真正的浮空。
afterAll(() => {
  const leftover = drainUnexpectedRejections();
  if (leftover.length === 0) return;
  const detail = leftover
    .map((r) => (r instanceof Error ? `${r.name}: ${r.message}` : String(r)))
    .join(" | ");
  throw new Error(
    `[ACF][unhandledRejection] 文件收尾窗口出现 ${leftover.length} 条浮空 rejection（无 test 可归属）：${detail}` +
      ` —— 请在该调用点消费 rejection（例：try/catch 或 .catch(() => {})），不要加 retry 或放宽断言。`,
  );
});

// ── jsdom Blob 对象 URL 桩（2026-12-29）：新版 jsdom + Vitest 下
// `URL.createObjectURL(blob)` 会读取 jsdom Blob 字节并抛
// "Vitest cannot read the bytes of a jsdom Blob"，使下载/导出类用例无法走到
// 真正要断言的请求参数。测试环境无需真实对象 URL，给确定性桩即可；
// 需要精确计数/自定义 URL 的用例可在测试内 Object.defineProperty 覆盖。
if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
  let objectUrlSeq = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:acf-test/${++objectUrlSeq}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
}
