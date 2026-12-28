/**
 * INNOV-11 · Local Workspace Diff Filmstrip & 1-Click Undo Ribbon 自测（零网络、纯 Node）。
 *
 * 覆盖：
 *   ① classifyFileRisk：.env* / 私钥凭据 / Dockerfile & K8s / CI workflow / 数据库 migrations /
 *      package.json & 锁文件 / 权限与安全配置 / 普通文件零误报 / 路径归一（Windows 分隔符、大小写等）
 *   ② summarizeLocalChanges & sortChangesForFilmstrip & splitChangePath：汇总计算、脏数值消毒、
 *      已回退剥离、按风险严重度稳定排序
 *   ③ 设计系统与动效守卫：零 antd、零 transition: all、零硬编码颜色、遵守 prefersReducedMotion 与 motion-reduce
 *   ④ 无 DOM React 渲染与交互冒烟：空态、A/M/D 与风险徽标、点击预览、单文件与整轮二次确认回退、
 *      敏感文件一键筛选、异步失败兜底与无嵌套 button 检查
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (got, want, msg) => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};

function makeReactRunner() {
  const hooks = [];
  let cursor = 0;
  let effects = [];

  const React = {
    __esModule: true,
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== true);
      if (typeof type === 'function') {
        return type({ ...(props || {}), children: flat.length <= 1 ? flat[0] : flat });
      }
      return { type: String(type), props: props || {}, children: flat };
    },
    useState(init) {
      const idx = cursor++;
      if (!(idx in hooks)) {
        hooks[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (next) => {
        hooks[idx] = typeof next === 'function' ? next(hooks[idx]) : next;
      };
      return [hooks[idx], setState];
    },
    useMemo(fn) {
      const idx = cursor++;
      hooks[idx] = fn();
      return hooks[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useRef(init) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = { current: init };
      return hooks[idx];
    },
    useEffect(fn) {
      effects.push(fn);
    },
  };
  React.default = React;

  return {
    React,
    render(renderFn) {
      cursor = 0;
      effects = [];
      const tree = renderFn();
      for (const eff of effects) {
        eff();
      }
      return tree;
    },
  };
}

function loadTsx(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`local-change-filmstrip selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectNodes(child, pred, out);
  }
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && Array.isArray(node.children)) {
    return node.children.map(textOf).join('');
  }
  return '';
}

const iconStub = new Proxy(
  {},
  {
    get(_target, prop) {
      return function Icon(props) {
        return { type: `icon:${String(prop)}`, props: props || {}, children: [] };
      };
    },
  },
);

const uiStub = {
  cn: (...parts) => parts.filter(Boolean).join(' '),
  Badge: ({ children, ...props }) => ({
    type: 'span',
    props: { 'data-slot': 'badge', ...props },
    children: Array.isArray(children) ? children : children !== undefined ? [children] : [],
  }),
  Button: ({ children, ...props }) => ({
    type: 'button',
    props: { 'data-slot': 'button', ...props },
    children: Array.isArray(children) ? children : children !== undefined ? [children] : [],
  }),
};

let reducedMotionFlag = false;
const runner = makeReactRunner();
const mod = loadTsx('./components/LocalChangeFilmstrip.tsx', {
  react: runner.React,
  'lucide-react': iconStub,
  '../ui': uiStub,
  '../utils/scroll-reduced': {
    prefersReducedMotion: () => reducedMotionFlag,
  },
});

const {
  LocalChangeFilmstrip,
  classifyFileRisk,
  summarizeLocalChanges,
  sortChangesForFilmstrip,
  normalizeChangePath,
  splitChangePath,
} = mod;

/* ============================================================================
 * ① classifyFileRisk 风险分类矩阵
 * ========================================================================== */

// 1a. .env* 与密钥凭据
for (const p of [
  '.env',
  '.env.local',
  '.env.production',
  'apps/admin-api/.env.staging',
  '.envrc',
  'certs/tls.key',
  'certs/server.pem',
  'config/secrets.yaml',
  '.npmrc',
  '.ssh/id_ed25519',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'high', `${p} 应归类为 high`);
  eq(r.category, 'env_secret', `${p} 应归类为 env_secret`);
  eq(r.tone, 'danger', `${p} 应使用 danger 红色语义色`);
  eq(r.isRisky, true, `${p} isRisky=true`);
  ok(r.label.length > 0 && r.reason.length > 0, `${p} 具备标签与原因说明`);
}

for (const p of ['.env.example', 'apps/web/.env.sample', '.env.template']) {
  const r = classifyFileRisk(p);
  eq(r.level, 'medium', `${p} 模板文件应归类为 medium`);
  eq(r.category, 'env_secret', `${p} 应归类为 env_secret`);
  eq(r.tone, 'warning', `${p} 应使用 warning 橙色语义色`);
  eq(r.isRisky, true, `${p} isRisky=true`);
}

// 1b. Dockerfile / Compose / K8s / Helm / Terraform
for (const p of [
  'Dockerfile',
  'docker/Dockerfile.prod',
  'apps/api/worker.Dockerfile',
  'docker-compose.yml',
  'compose.prod.yaml',
  'deploy/k8s/deployment.yaml',
  'infra/kubernetes/ingress.yaml',
  'charts/api/values.yaml',
  'k8s/kustomization.yaml',
  'infra/terraform/main.tf',
  'deploy/nginx.conf',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'high', `${p} 应归类为 high`);
  eq(r.category, 'container_infra', `${p} 应归类为 container_infra`);
  eq(r.tone, 'danger', `${p} 应使用 danger 红色语义色`);
}
eq(classifyFileRisk('.dockerignore').level, 'medium', '.dockerignore 归类为 medium');
eq(classifyFileRisk('.dockerignore').tone, 'warning', '.dockerignore 使用 warning 橙色');

// 1c. CI Workflow
for (const p of [
  '.github/workflows/ci.yml',
  '.github/workflows/release.yaml',
  '.github/actions/deploy/action.yml',
  '.gitlab-ci.yml',
  'Jenkinsfile',
  '.circleci/config.yml',
  'azure-pipelines.yml',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'high', `${p} 应归类为 high`);
  eq(r.category, 'ci_workflow', `${p} 应归类为 ci_workflow`);
  eq(r.tone, 'danger', `${p} 应使用 danger 红色语义色`);
}

// 1d. 数据库 migrations/ 与 Schema
for (const p of [
  'migrations/001_init.sql',
  'apps/admin-api/src/migrations/1735000000-add-audit.ts',
  'prisma/migrations/20260401_init/migration.sql',
  'prisma/schema.prisma',
  'db/migrate/20260401_create_tokens.rb',
  'alembic/versions/0001_init.py',
  'sql/20260401_drop_legacy.sql',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'high', `${p} 应归类为 high`);
  eq(r.category, 'db_migration', `${p} 应归类为 db_migration`);
  eq(r.tone, 'danger', `${p} 应使用 danger 红色语义色`);
}

// 1e. package.json 与依赖锁文件
for (const p of [
  'package.json',
  'apps/executor-desktop/package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
  'go.sum',
  'pyproject.toml',
  'uv.lock',
  'requirements-prod.txt',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'medium', `${p} 应归类为 medium`);
  eq(r.category, 'dependency_manifest', `${p} 应归类为 dependency_manifest`);
  eq(r.tone, 'warning', `${p} 应使用 warning 橙色语义色`);
  eq(r.isRisky, true, `${p} isRisky=true`);
}

// 1f. 权限/安全配置
for (const p of [
  '.github/CODEOWNERS',
  'CODEOWNERS',
  'config/rbac.yaml',
  'infra/iam/policy.json',
  'apps/api/src/security/permissions.ts',
  'apps/executor-desktop/build/entitlements.mac.plist',
  'policies/authz.rego',
  'etc/sudoers',
  'config/cors.config.ts',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'high', `${p} 应归类为 high`);
  eq(r.category, 'security_permission', `${p} 应归类为 security_permission`);
  eq(r.tone, 'danger', `${p} 应使用 danger 红色语义色`);
}

// 1g. 普通代码与文档：严禁误报
for (const p of [
  'apps/executor-desktop/src/renderer/App.tsx',
  'src/components/EnvHint.tsx',
  'src/utils/lock-helper.ts',
  'docs/dockerfile-guide.md',
  'docs/migrations/readme.md',
  'docs/security/overview.md',
  'README.md',
  '',
  '   ',
]) {
  const r = classifyFileRisk(p);
  eq(r.level, 'normal', `${p || '(empty)'} 不应误报风险`);
  eq(r.category, 'normal', `${p || '(empty)'} category=normal`);
  eq(r.isRisky, false, `${p || '(empty)'} isRisky=false`);
  eq(r.tone, 'neutral', `${p || '(empty)'} tone=neutral`);
}

// 1h. 路径归一与大小写鲁棒性
eq(normalizeChangePath('  .\\apps\\\\api\\.env.local  '), 'apps/api/.env.local', 'Windows 路径与 ./ 前缀归一');
eq(classifyFileRisk('apps\\api\\.ENV.LOCAL').category, 'env_secret', 'Windows 大写 .ENV.LOCAL 识别正确');
eq(classifyFileRisk('./DOCKERFILE').category, 'container_infra', '大写 ./DOCKERFILE 识别正确');
eq(classifyFileRisk('deploy\\k8s\\service.yaml').category, 'container_infra', 'Windows k8s 路径识别正确');
eq(splitChangePath('.env'), { fileName: '.env', dirName: '' }, '根目录文件拆分正确');
eq(
  splitChangePath('apps\\admin-api\\src\\migrations\\001.sql'),
  { fileName: '001.sql', dirName: 'apps/admin-api/src/migrations' },
  '嵌套路径拆分正确',
);

/* ============================================================================
 * ② summarizeLocalChanges & sortChangesForFilmstrip 汇总与排序
 * ========================================================================== */

eq(
  summarizeLocalChanges([]),
  {
    totalFiles: 0,
    activeFiles: 0,
    revertedFiles: 0,
    addedFiles: 0,
    modifiedFiles: 0,
    deletedFiles: 0,
    totalAddedLines: 0,
    totalRemovedLines: 0,
    highRiskCount: 0,
    mediumRiskCount: 0,
    riskyCount: 0,
    riskyPaths: [],
    categories: [],
  },
  '空清单汇总全零',
);

const sampleEntries = [
  { path: 'src/utils/format.ts', status: 'M', added: 18, removed: 4, stepSeq: 1 },
  { path: 'package.json', status: 'M', added: 3, removed: 1, stepSeq: 2 },
  { path: '.env.production', status: 'M', added: 2, removed: 0, stepSeq: 3 },
  { path: 'apps/admin-api/src/migrations/004_audit.sql', status: 'A', added: 42.8, removed: -5, stepSeq: 4 },
  { path: 'src/legacy/old.ts', status: 'D', added: Number.NaN, removed: 25, stepSeq: 5 },
  { path: '.github/workflows/deploy.yml', status: 'M', added: 10, removed: 2, reverted: true, stepSeq: 6 },
];

const summary = summarizeLocalChanges(sampleEntries);
eq(summary.totalFiles, 6, '总文件数含已回退条目');
eq(summary.activeFiles, 5, '活跃文件数排除已回退条目');
eq(summary.revertedFiles, 1, '已回退文件数精确计数');
eq(summary.addedFiles, 1, '新增文件数=1');
eq(summary.modifiedFiles, 3, '修改文件数=3（已回退不计入）');
eq(summary.deletedFiles, 1, '删除文件数=1');
eq(summary.totalAddedLines, 18 + 3 + 2 + 42, '总新增行完成小数截断与 NaN 消毒，排除已回退');
eq(summary.totalRemovedLines, 4 + 1 + 0 + 0 + 25, '总删除行完成负数归零消毒，排除已回退');
eq(summary.highRiskCount, 2, '活跃高危文件=2（.env.production + migration，已回退 CI 不计入）');
eq(summary.mediumRiskCount, 1, '活跃警戒文件=1（package.json）');
eq(summary.riskyCount, 3, '总活跃敏感文件=3');
eq(
  summary.riskyPaths,
  ['package.json', '.env.production', 'apps/admin-api/src/migrations/004_audit.sql'],
  'riskyPaths 保留活跃敏感文件路径',
);
eq(
  summary.categories,
  ['env_secret', 'db_migration', 'dependency_manifest'],
  'categories 按严重度顺序去重输出',
);

const sorted = sortChangesForFilmstrip(sampleEntries);
eq(
  sorted.map((s) => s.normalizedPath),
  [
    '.env.production',
    'apps/admin-api/src/migrations/004_audit.sql',
    'package.json',
    'src/utils/format.ts',
    'src/legacy/old.ts',
    '.github/workflows/deploy.yml',
  ],
  '排序结果：高危在前、警戒次之、普通其后、已回退末尾且同级稳定',
);

/* ============================================================================
 * ③ 设计系统与无障碍静态守卫
 * ========================================================================== */

const componentSrc = readFileSync(resolve(here, './components/LocalChangeFilmstrip.tsx'), 'utf8');
ok(!/from\s+['"](?:antd|@ant-design\/)/.test(componentSrc), '零 antd / @ant-design 导入');
ok(!/transition\s*:\s*all\b|transition-all\b/.test(componentSrc), '严禁 transition: all / transition-all');
ok(!/#[0-9a-fA-F]{3,8}\b/.test(componentSrc), '严禁硬编码十六进制颜色值');
ok(!/\brgba?\s*\(/.test(componentSrc), '严禁硬编码 rgb/rgba 颜色值');
ok(componentSrc.includes('prefersReducedMotion'), '显式调用 prefersReducedMotion');
ok(componentSrc.includes('motion-reduce:'), '具备 motion-reduce 样式降级');

/* ============================================================================
 * ④ 无 DOM React 渲染与交互冒烟
 * ========================================================================== */

// 4a. 空数组返回 null（零界面噪音）
const emptyTree = runner.render(() =>
  LocalChangeFilmstrip({ changes: [] }),
);
eq(emptyTree, null, '空变更列表严格返回 null');

// 4b. 完整渲染、预览、单文件与整轮二次确认、筛选、失败兜底
const inspected = [];
const revertedFiles = [];
let revertedTurnCalls = 0;
let failNextSingleRevert = false;

const renderFilmstrip = () =>
  runner.render(() =>
    LocalChangeFilmstrip({
      changes: sampleEntries,
      activePath: 'src/utils/format.ts',
      turnLabel: '第 4 轮修改',
      onInspectFile: (path) => {
        inspected.push(path);
      },
      onRevertFile: async (path) => {
        if (failNextSingleRevert) {
          failNextSingleRevert = false;
          throw new Error('git checkout 冲突');
        }
        revertedFiles.push(path);
      },
      onRevertTurn: async () => {
        revertedTurnCalls += 1;
      },
    }),
  );

let tree = renderFilmstrip();
ok(tree && tree.props['data-testid'] === 'local-change-filmstrip', '根节点 data-testid 正确');
eq(tree.props['data-risk-level'], 'high', '含高危文件时根节点标记 high');

const cards = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-card');
eq(cards.length, 6, '渲染全部 6 张胶片卡片');
eq(cards[0].props['data-path'], '.env.production', '首张卡片置顶高危 .env.production');

// 校验无嵌套 button（a11y 硬规则）
const allButtons = collectNodes(tree, (n) => n.type === 'button');
for (const btn of allButtons) {
  const nestedBtns = collectNodes(btn.children, (n) => n.type === 'button');
  eq(nestedBtns.length, 0, '任何 button 内部严禁嵌套子 button');
}

// 校验 A/M/D 与行计数文本
const headerTotals = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-line-totals')[0];
ok(textOf(headerTotals).includes('+65') && textOf(headerTotals).includes('-30'), '顶部总览等宽行计数准确 (+65 / -30)');

// 点击首张卡片的预览按钮
const firstInspectBtn = collectNodes(cards[0], (n) => n.props?.['data-testid'] === 'filmstrip-inspect-btn')[0];
firstInspectBtn.props.onClick();
eq(inspected, ['.env.production'], '点击卡片触发 onInspectFile(".env.production")');

// 点击单文件回退：先出二次确认，绝不直接调用 onRevertFile
const firstRevertTrigger = collectNodes(
  cards[0],
  (n) => n.props?.['data-testid'] === 'filmstrip-revert-file-trigger',
)[0];
firstRevertTrigger.props.onClick();
eq(revertedFiles, [], '首次点击单文件回退不直接执行，必须经过二次确认');

tree = renderFilmstrip();
let confirmBar = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-bar')[0];
ok(Boolean(confirmBar), '展示内联二次确认条');
eq(confirmBar.props.role, 'alertdialog', '二次确认条具备 alertdialog 语义');
eq(confirmBar.props['data-confirm-kind'], 'file', '二次确认类型为单文件');
ok(textOf(confirmBar).includes('.env.production'), '确认条明确列出待回退路径');

// 点击取消：关闭确认条且不触发回调
const cancelBtn = collectNodes(confirmBar, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-cancel')[0];
cancelBtn.props.onClick();
tree = renderFilmstrip();
eq(
  collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-bar').length,
  0,
  '点击取消后关闭二次确认条',
);
eq(revertedFiles, [], '取消后未调用 onRevertFile');

// 再次点击单文件回退并确认：异步触发一次并展示成功反馈
collectNodes(
  collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-card')[0],
  (n) => n.props?.['data-testid'] === 'filmstrip-revert-file-trigger',
)[0].props.onClick();
tree = renderFilmstrip();
confirmBar = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-bar')[0];
await collectNodes(confirmBar, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-accept')[0].props.onClick();
eq(revertedFiles, ['.env.production'], '确认后精确调用一次 onRevertFile');

tree = renderFilmstrip();
const okFeedback = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-feedback')[0];
ok(okFeedback && okFeedback.props.role === 'status', '单文件回退成功后输出 status 反馈');

// 异步失败兜底：不抛出未捕获异常，渲染 alert 反馈
failNextSingleRevert = true;
collectNodes(
  collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-card')[1],
  (n) => n.props?.['data-testid'] === 'filmstrip-revert-file-trigger',
)[0].props.onClick();
tree = renderFilmstrip();
confirmBar = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-bar')[0];
await collectNodes(confirmBar, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-accept')[0].props.onClick();
tree = renderFilmstrip();
const errFeedback = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-feedback')[0];
ok(errFeedback && errFeedback.props.role === 'alert', '单文件回退失败输出 alert 提示');
ok(textOf(errFeedback).includes('git checkout 冲突'), '失败提示保留原始错误摘要');

// 整轮回退二次确认
const turnTrigger = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-revert-turn-trigger')[0];
turnTrigger.props.onClick();
eq(revertedTurnCalls, 0, '首次点击整轮回退不直接触发 onRevertTurn');
tree = renderFilmstrip();
confirmBar = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-bar')[0];
eq(confirmBar.props['data-confirm-kind'], 'turn', '整轮回退进入 turn 二次确认');
ok(textOf(confirmBar).includes('含 3 个敏感文件'), '整轮回退确认条警示敏感文件数');
await collectNodes(confirmBar, (n) => n.props?.['data-testid'] === 'filmstrip-confirm-accept')[0].props.onClick();
eq(revertedTurnCalls, 1, '确认后触发一次 onRevertTurn');

// 折叠摘要不混入危险操作，点敏感筛选会先显示变更。
tree = renderFilmstrip();
collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-collapse-toggle')[0].props.onClick();
tree = renderFilmstrip();
eq(collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-revert-turn-trigger').length, 0, '折叠后无整轮回退入口');
eq(collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-track').length, 0, '折叠后不展示变更列表');

// 敏感文件筛选切换
tree = renderFilmstrip();
const filterBtn = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-risk-filter')[0];
eq(filterBtn.props['aria-pressed'], false, '默认显示全部变更');
filterBtn.props.onClick();
tree = renderFilmstrip();
const filteredCards = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-card');
eq(filteredCards.length, 3, '开启敏感筛选后仅显示 3 个活跃敏感文件');

// 横向滚动遵守 prefersReducedMotion
const scrollCalls = [];
const trackNode = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-track')[0];
ok(Boolean(trackNode), '存在横向胶片轨容器');
// 恢复全部文件以露出左右滚动微按钮（>3 张卡片）
collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-risk-filter')[0].props.onClick();
tree = renderFilmstrip();
// 绑定 mock scrollBy 到 stripRef
const nextScrollBtn = collectNodes(tree, (n) => n.props?.['aria-label'] === '向右滚动变更胶片')[0];
ok(Boolean(nextScrollBtn), '超过 3 张卡片时渲染横向滚动按钮');
// 找到组件内的 stripRef（即带 ref 的 filmstrip-track）
const fullTrack = collectNodes(tree, (n) => n.props?.['data-testid'] === 'filmstrip-track')[0];
fullTrack.props.ref.current = {
  scrollBy: (opts) => scrollCalls.push(opts),
};
reducedMotionFlag = false;
nextScrollBtn.props.onClick();
reducedMotionFlag = true;
nextScrollBtn.props.onClick();
eq(
  scrollCalls,
  [
    { left: 240, behavior: 'smooth' },
    { left: 240, behavior: 'auto' },
  ],
  '横向滚动在 prefersReducedMotion=true 时自动降级为 behavior: auto',
);

console.log(`local-change-filmstrip selftest: all ${checks} checks passed`);
