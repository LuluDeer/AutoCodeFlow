/**
 * INNOV-1 · 本地异常哨兵（Smart Error Detector）端到端自检 —— 裸 Node ESM，零网络、零 Electron。
 *
 * 运行：
 *   cd apps/executor-desktop && node src/renderer/smart-error-detector.selftest.mjs
 *
 * 覆盖面：
 *   ① 7 类真实报错识别（k8s / database / network / typescript / runtime_stack / http_5xx / oom_exit）；
 *   ② 普通聊天、业务代码、SQL、YAML、JSON、INFO 日志与对话提问严格返回 null（零误报）；
 *   ③ 本地凭据脱敏与精确计数（Bearer / acf_* / sk-* / eyJ* JWT / URL userinfo / password= / token= / PEM），
 *      断言 headline / sanitizedSnippet / suggestedPromptZh / suggestedPromptEn 均零泄漏；
 *   ④ 超长日志边界与长度截断保护（头部报错、尾部 Python Traceback、自定义长度上限、不截断 [REDACTED] 标记）；
 *   ⑤ SmartErrorDetectorBanner 组件渲染、双语切换、诊断派发、忽略/新报错重现，以及设计系统守卫静态契约。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const DETECTOR_PATH = resolve(here, 'utils/smart-error-detector.ts');
const BANNER_PATH = resolve(here, 'components/SmartErrorDetectorBanner.tsx');

function loadTsModule(filePath, deps = {}) {
  const source = readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: filePath,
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
    throw new Error(`smart-error-detector.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

const detector = loadTsModule(DETECTOR_PATH);
const {
  detectErrorSnippet,
  redactSensitiveText,
  REDACTED_PLACEHOLDER,
  DEFAULT_MAX_SNIPPET_LENGTH,
  DEFAULT_MAX_HEADLINE_LENGTH,
  ERROR_CATEGORY_LABELS,
} = detector;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── ① 7 类真实报错识别 ───────────────────────────────────────────────────────

test('k8s: 识别 kubectl CrashLoopBackOff / ImagePullBackOff / Error from server', () => {
  const podTable = [
    'NAME                         READY   STATUS             RESTARTS       AGE',
    'order-api-7f8b6d9c4-x2k9p    0/1     CrashLoopBackOff   6 (42s ago)    14m',
  ].join('\n');
  const res = detectErrorSnippet(podTable);
  assert.ok(res, 'CrashLoopBackOff 必须命中');
  assert.equal(res.category, 'k8s');
  assert.equal(res.confidence, 'high');
  assert.match(res.headline, /CrashLoopBackOff/, 'headline 跳过表头直指异常行');
  assert.equal(res.redactionCount, 0);
  assert.match(res.suggestedPromptZh, /Kubernetes/);
  assert.match(res.suggestedPromptEn, /Kubernetes/);

  const pullErr = detectErrorSnippet(
    'Warning  Failed  1m (x4 over 3m)  kubelet  Back-off pulling image "registry.internal/api:v2" (ImagePullBackOff)',
  );
  assert.equal(pullErr?.category, 'k8s');
  assert.equal(pullErr?.confidence, 'high');

  const rbacErr = detectErrorSnippet(
    'Error from server (Forbidden): pods is forbidden: User "ci-bot" cannot list resource "pods" in namespace "prod"',
  );
  assert.equal(rbacErr?.category, 'k8s');
  assert.equal(rbacErr?.confidence, 'high');
});

test('database: 识别 PostgreSQL 22P02 / 42703、MySQL 1062 与 ORM QueryFailedError', () => {
  const pg22p02 = detectErrorSnippet(
    'ERROR:  invalid input syntax for type uuid: "not-a-uuid"\nSQLSTATE: 22P02\nLINE 1: SELECT * FROM jobs WHERE id = \'not-a-uuid\';',
  );
  assert.equal(pg22p02?.category, 'database');
  assert.equal(pg22p02?.confidence, 'high');
  assert.match(pg22p02.headline, /invalid input syntax for type uuid/i);

  const pg42703 = detectErrorSnippet(
    'pq: ERROR: column "tenant_slug" of relation "executions" does not exist (SQLSTATE 42703)',
  );
  assert.equal(pg42703?.category, 'database');
  assert.equal(pg42703?.confidence, 'high');

  const mysqlDup = detectErrorSnippet(
    "ERROR 1062 (23000): Duplicate entry 'ops@example.com' for key 'users.uniq_email'",
  );
  assert.equal(mysqlDup?.category, 'database');
  assert.equal(mysqlDup?.confidence, 'high');

  const typeormErr = detectErrorSnippet(
    [
      'QueryFailedError: duplicate key value violates unique constraint "UQ_executor_name"',
      '    at PostgresQueryRunner.query (/app/node_modules/typeorm/driver/postgres/PostgresQueryRunner.js:219:19)',
    ].join('\n'),
  );
  assert.equal(typeormErr?.category, 'database', '带堆栈的 DB 报错优先归类 database');
});

test('network: 识别 ECONNREFUSED / ENOTFOUND / ETIMEDOUT / Go dial tcp', () => {
  const connRefused = detectErrorSnippet(
    [
      'Error: connect ECONNREFUSED 127.0.0.1:5432',
      '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1605:16)',
    ].join('\n'),
  );
  assert.equal(connRefused?.category, 'network', '带 Node 堆栈的 ECONNREFUSED 优先归类 network');
  assert.equal(connRefused?.confidence, 'high');
  assert.match(connRefused.headline, /ECONNREFUSED/);

  const dnsErr = detectErrorSnippet(
    'Error: getaddrinfo ENOTFOUND redis.internal.svc.cluster.local',
  );
  assert.equal(dnsErr?.category, 'network');
  assert.equal(dnsErr?.confidence, 'high');

  const goDial = detectErrorSnippet(
    'dial tcp 10.0.4.18:6379: connect: connection refused',
  );
  assert.equal(goDial?.category, 'network');
  assert.equal(goDial?.confidence, 'high');
});

test('typescript: 识别 TS2345 / TS2322 编译器报错', () => {
  const ts2345 = detectErrorSnippet(
    "src/services/dispatch.ts(42,15): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.",
  );
  assert.equal(ts2345?.category, 'typescript');
  assert.equal(ts2345?.confidence, 'high');
  assert.match(ts2345.headline, /TS2345/);

  const ts2322 = detectErrorSnippet(
    "src/components/Panel.tsx:18:7 - error TS2322: Type 'number' is not assignable to type 'string'.",
  );
  assert.equal(ts2322?.category, 'typescript');
  assert.equal(ts2322?.confidence, 'high');
});

test('runtime_stack: 识别 Node / Python / Java / Go / Rust 堆栈并智能抽取 headline', () => {
  const nodeStack = detectErrorSnippet(
    [
      "TypeError: Cannot read properties of undefined (reading 'tenantId')",
      '    at resolveTenant (file:///app/src/auth/context.ts:42:18)',
      '    at async handleRequest (file:///app/src/server.ts:119:9)',
    ].join('\n'),
  );
  assert.equal(nodeStack?.category, 'runtime_stack');
  assert.equal(nodeStack?.confidence, 'high');
  assert.match(nodeStack.headline, /TypeError:/);

  const pyTraceback = detectErrorSnippet(
    [
      'Traceback (most recent call last):',
      '  File "/app/worker/runner.py", line 88, in execute',
      '    payload = json.loads(raw_body)',
      '  File "/usr/lib/python3.11/json/__init__.py", line 346, in loads',
      '    return _default_decoder.decode(s)',
      'json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)',
    ].join('\n'),
  );
  assert.equal(pyTraceback?.category, 'runtime_stack');
  assert.equal(pyTraceback?.confidence, 'high');
  assert.match(
    pyTraceback.headline,
    /JSONDecodeError/,
    'Python Traceback 的 headline 应提取末尾根因异常而非 Traceback 标题行',
  );

  const javaStack = detectErrorSnippet(
    [
      'Exception in thread "http-nio-8080-exec-4" java.lang.NullPointerException: Cannot invoke "User.getId()" because "user" is null',
      '    at com.acme.OrderService.createOrder(OrderService.java:74)',
      '    at com.acme.OrderController.post(OrderController.java:39)',
    ].join('\n'),
  );
  assert.equal(javaStack?.category, 'runtime_stack');
  assert.equal(javaStack?.confidence, 'high');

  const goPanic = detectErrorSnippet(
    [
      'panic: runtime error: invalid memory address or nil pointer dereference',
      '[signal SIGSEGV: segmentation violation code=0x1 addr=0x0 pc=0x7f4a21]',
      '',
      'goroutine 19 [running]:',
      'main.handleWebhook(0xc00012a000)',
      '\t/app/cmd/server/webhook.go:112 +0x45',
    ].join('\n'),
  );
  assert.equal(goPanic?.category, 'runtime_stack');
  assert.equal(goPanic?.confidence, 'high');
  assert.match(goPanic.headline, /^panic:/);

  const rustPanic = detectErrorSnippet(
    "thread 'tokio-runtime-worker' panicked at src/queue.rs:91:14:\ncalled `Option::unwrap()` on a `None` value",
  );
  assert.equal(rustPanic?.category, 'runtime_stack');
  assert.equal(rustPanic?.confidence, 'high');
});

test('http_5xx: 识别 HTTP 502 / 503 / 504 网关与上游错误', () => {
  const http502 = detectErrorSnippet(
    'HTTP/1.1 502 Bad Gateway\nServer: nginx/1.25.4\nContent-Type: text/html',
  );
  assert.equal(http502?.category, 'http_5xx');
  assert.equal(http502?.confidence, 'high');

  const axios503 = detectErrorSnippet(
    [
      'AxiosError: Request failed with status code 503',
      '    at settle (/app/node_modules/axios/dist/node/axios.cjs:1967:12)',
    ].join('\n'),
  );
  assert.equal(axios503?.category, 'http_5xx', '带堆栈的 503 优先归类 http_5xx');

  const nginx504 = detectErrorSnippet(
    '2026/12/26 10:14:22 [error] 29#29: *184 upstream timed out (110: Connection timed out), nginx 504 Gateway Time-out',
  );
  assert.equal(nginx504?.category, 'http_5xx');
  assert.equal(nginx504?.confidence, 'high');
});

test('oom_exit: 识别 Docker exit 137 / OOMKilled / V8 heap OOM / Java OutOfMemoryError', () => {
  const docker137 = detectErrorSnippet(
    'Container acf-worker-1 exited with code 137',
  );
  assert.equal(docker137?.category, 'oom_exit');
  assert.equal(docker137?.confidence, 'high');

  const oomKilled = detectErrorSnippet(
    'State:          Terminated\n  Reason:       OOMKilled\n  Exit Code:    137',
  );
  assert.equal(oomKilled?.category, 'oom_exit');
  assert.equal(oomKilled?.confidence, 'high');

  const nodeOom = detectErrorSnippet(
    'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
  );
  assert.equal(nodeOom?.category, 'oom_exit');
  assert.equal(nodeOom?.confidence, 'high');

  const javaOom = detectErrorSnippet(
    'java.lang.OutOfMemoryError: Java heap space\n    at java.base/java.util.Arrays.copyOf(Arrays.java:3512)',
  );
  assert.equal(javaOom?.category, 'oom_exit');
  assert.equal(javaOom?.confidence, 'high');
});

// ── ② 普通文本与代码片段零误报 ────────────────────────────────────────────────

test('零误报: 空输入、普通聊天、代码片段、SQL、YAML、JSON、INFO 日志、提问均返回 null', () => {
  const nonErrors = [
    null,
    undefined,
    '',
    '   \n\t  ',
    'hi',
    '帮我优化一下登录页的加载速度，首屏目前大概需要 2 秒。',
    'Can you refactor the user service and add unit tests for the 502 retry helper?',
    '明天下午 3 点在 502 会议室评审发布计划，参会共 137 人。',
    '请问 Kubernetes 的 CrashLoopBackOff 和 OOMKilled 有什么区别？',
    'What does ECONNREFUSED mean in Node.js?',
    [
      'export async function fetchOrder(id: string) {',
      '  const res = await fetch(`/api/orders/${id}`);',
      '  if (res.status === 502 || res.status == 503) throw new Error("upstream error");',
      '  return res.json();',
      '}',
    ].join('\n'),
    [
      'def divide(a: int, b: int) -> float:',
      '    if b == 0:',
      '        raise ValueError("division by zero")',
      '    return a / b',
    ].join('\n'),
    'public class CustomTimeoutException extends RuntimeException {}',
    'if err != nil { return fmt.Errorf("request failed: %w", err) }',
    'SELECT u.id, u.email FROM users u WHERE u.status = \'active\' ORDER BY u.created_at DESC LIMIT 20;',
    [
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      '  name: api-server',
      'spec:',
      '  replicas: 3',
      '  template:',
      '    spec:',
      '      containers:',
      '        - name: api',
      '          image: registry.internal/api:1.4.2',
    ].join('\n'),
    [
      '2026-12-26T08:00:01.120Z INFO  [http] GET /api/health 200 4ms',
      '2026-12-26T08:00:02.450Z INFO  [worker] heartbeat ok activeJobs=2',
    ].join('\n'),
    JSON.stringify({ name: 'order-service', version: '2.1.0', scripts: { build: 'tsc' } }, null, 2),
  ];

  for (const sample of nonErrors) {
    const res = detectErrorSnippet(sample);
    assert.equal(
      res,
      null,
      `普通内容不应误报为异常: ${typeof sample === 'string' ? sample.slice(0, 80) : String(sample)}`,
    );
  }
});

// ── ③ 本地凭据脱敏与精确计数 ──────────────────────────────────────────────────

test('本地脱敏: Bearer / acf_* / sk-* / eyJ* JWT / URL userinfo / password= / token= 全部打码且精确计数', () => {
  const jwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEyMyIsInJvbGUiOiJhZG1pbiJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const bearerSecret = 'opaque_bearer_token_99887766';
  const acfToken = 'acf_exec_9876543210abcdef';
  const skKey = 'sk-proj-abc1234567890xyz';
  const urlCreds = 'deploy_bot:UltraSecret99';
  const rawPassword = 'DbPassword!2026';
  const rawToken = 'sess_tok_77889900';

  const dirtyLog = [
    `HTTP/1.1 502 Bad Gateway calling https://${urlCreds}@gateway.internal/v1/jobs?token=${rawToken}`,
    `Authorization: Bearer ${bearerSecret}`,
    `X-Executor-Key: ${acfToken}`,
    `X-Model-Key: ${skKey}`,
    `X-Id-Token: ${jwt}`,
    `PGPASSWORD=${rawPassword} max_tokens: 4096 invalid token: expired`,
  ].join('\n');

  const res = detectErrorSnippet(dirtyLog);
  assert.ok(res, '含凭据的 502 日志必须命中');
  assert.equal(res.category, 'http_5xx');
  assert.equal(res.redactionCount, 7, '7 处独立敏感凭据应精确计数，不重复计数、不误伤 max_tokens 与 invalid token: expired');

  const outputs = [
    res.headline,
    res.sanitizedSnippet,
    res.suggestedPromptZh,
    res.suggestedPromptEn,
  ];
  const secrets = [jwt, bearerSecret, acfToken, skKey, urlCreds, rawPassword, rawToken];
  for (const out of outputs) {
    for (const secret of secrets) {
      assert.ok(!out.includes(secret), `敏感凭据不得泄漏: ${secret.slice(0, 12)}...`);
    }
  }

  // 验证诊断上下文仍完整保留（域名、路径、非敏感指标）
  assert.match(res.sanitizedSnippet, /https:\/\/\[REDACTED\]@gateway\.internal\/v1\/jobs\?token=\[REDACTED\]/);
  assert.match(res.sanitizedSnippet, /Authorization: Bearer \[REDACTED\]/);
  assert.match(res.sanitizedSnippet, /max_tokens: 4096/);
  assert.match(res.sanitizedSnippet, /invalid token: expired/);
  assert.match(res.suggestedPromptZh, /已自动脱敏|已在本地自动脱敏 7 处/);
  assert.match(res.suggestedPromptEn, /7 sensitive items locally redacted/);
});

test('本地脱敏防重复计数: Bearer JWT / token=acf_* / PEM 私钥块不重复叠加', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJhY2YifQ.sig1234567890';
  const text = [
    `Authorization: Bearer ${jwt}`,
    'token=acf_live_112233445566',
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n-----END PRIVATE KEY-----',
  ].join('\n');
  const { text: redacted, redactionCount } = redactSensitiveText(text);
  assert.equal(redactionCount, 3, 'Bearer JWT + token=acf_* + PEM 共计 3 处，不重复计数');
  assert.ok(!redacted.includes(jwt));
  assert.ok(!redacted.includes('acf_live_112233445566'));
  assert.ok(!redacted.includes('MIIEvQIBADAN'));
  assert.equal(redacted.split(REDACTED_PLACEHOLDER).length - 1, 3);
});

// ── ④ 超长日志与长度截断保护 ──────────────────────────────────────────────────

test('长度截断保护: 50KB 日志毫秒级完成、截断不超上限、尾部 Python Traceback 不丢失且不劈断 [REDACTED]', () => {
  const paddingLine = '2026-12-26T10:00:00Z DEBUG worker step payload=ok latency_ms=12\n';
  const hugePrefix = paddingLine.repeat(750); // ~48KB

  const topErrorLog = `Error: connect ECONNREFUSED 10.0.0.5:5432 token=super_secret_001\n${hugePrefix}`;
  const t0 = Date.now();
  const topRes = detectErrorSnippet(topErrorLog);
  const elapsedMs = Date.now() - t0;
  assert.ok(topRes, '超长日志头部报错必须命中');
  assert.equal(topRes.category, 'network');
  assert.ok(elapsedMs < 500, `超长日志处理应极速完成（实际 ${elapsedMs}ms）`);
  assert.ok(
    topRes.sanitizedSnippet.length <= DEFAULT_MAX_SNIPPET_LENGTH,
    `sanitizedSnippet 长度 ${topRes.sanitizedSnippet.length} 不得超过 ${DEFAULT_MAX_SNIPPET_LENGTH}`,
  );
  assert.match(topRes.sanitizedSnippet, /\[truncated \d+ chars\]/);
  assert.ok(!topRes.sanitizedSnippet.includes('super_secret_001'));
  assert.equal(topRes.redactionCount, 1);

  const bottomPythonLog = `${hugePrefix}Traceback (most recent call last):\n  File "/app/jobs/sync.py", line 142, in run\n    fetch(url)\nRuntimeError: upstream cursor expired`;
  const bottomRes = detectErrorSnippet(bottomPythonLog);
  assert.ok(bottomRes, '超长日志尾部 Python Traceback 必须命中');
  assert.equal(bottomRes.category, 'runtime_stack');
  assert.match(bottomRes.headline, /RuntimeError: upstream cursor expired/);
  assert.ok(bottomRes.sanitizedSnippet.length <= DEFAULT_MAX_SNIPPET_LENGTH);
  assert.match(bottomRes.sanitizedSnippet, /RuntimeError: upstream cursor expired/);

  // 自定义紧凑上限 + 超长首行截断 + 绝不截出残缺的 [REDACT
  const longLine = `src/index.ts(1,1): error TS2345: ${'A'.repeat(180)} token=acf_secret_1234567890 ${'B'.repeat(220)}`;
  const compact = detectErrorSnippet(longLine, { maxSnippetLength: 260, maxHeadlineLength: 90 });
  assert.ok(compact);
  assert.ok(compact.headline.length <= 90, `headline 长度 ${compact.headline.length} <= 90`);
  assert.ok(compact.headline.endsWith('…'));
  assert.ok(compact.sanitizedSnippet.length <= 260);
  assert.ok(!compact.sanitizedSnippet.includes('acf_secret_1234567890'));
  assert.doesNotMatch(compact.sanitizedSnippet, /\[REDACT(?!ED\])/);
});

// ── ⑤ SmartErrorDetectorBanner 组件行为与设计系统守卫 ─────────────────────────

function createReactStub() {
  let stateIndex = 0;
  let states = [];
  let memos = [];
  let memoIndex = 0;

  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props || {}),
          children: children.length <= 1 ? children[0] : children,
        },
      };
    },
    useState(initial) {
      const idx = stateIndex;
      stateIndex += 1;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useMemo(factory, deps) {
      const idx = memoIndex;
      memoIndex += 1;
      const prev = memos[idx];
      if (prev && deps && prev.deps.length === deps.length && prev.deps.every((d, i) => Object.is(d, deps[i]))) {
        return prev.value;
      }
      const value = factory();
      memos[idx] = { deps: deps || [], value };
      return value;
    },
  };

  return {
    react,
    reset() {
      states = [];
      memos = [];
    },
    render(Component, props) {
      stateIndex = 0;
      memoIndex = 0;
      return Component(props);
    },
  };
}

function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) walkTree(child, visit);
  } else if (children && typeof children === 'object') {
    walkTree(children, visit);
  }
}

function findByTestId(tree, testId) {
  const hits = [];
  walkTree(tree, (node) => {
    if (node.props?.['data-testid'] === testId) hits.push(node);
  });
  return hits;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

test('SmartErrorDetectorBanner: 未命中返回 null、命中渲染双语/脱敏徽标、点击派发与忽略/新片段恢复', () => {
  const stub = createReactStub();
  const IconStub = (props) => stub.react.createElement('svg', props);
  const uiStub = {
    Badge: (props) => stub.react.createElement('span', { ...props, 'data-ui': 'badge' }, props.children),
    Button: (props) => stub.react.createElement('button', { ...props, 'data-ui': 'button' }, props.children),
    cn: (...parts) => parts.filter(Boolean).join(' '),
  };

  let currentLocale = 'zh';
  const bannerMod = loadTsModule(BANNER_PATH, {
    react: { default: stub.react, ...stub.react },
    'lucide-react': {
      AlertTriangle: IconStub,
      ShieldCheck: IconStub,
      Sparkles: IconStub,
      X: IconStub,
    },
    '../i18n': { getRendererLocale: () => currentLocale },
    '../ui': uiStub,
    '../utils/smart-error-detector': detector,
  });

  const Banner = bannerMod.SmartErrorDetectorBanner;
  assert.equal(bannerMod.default, Banner, '默认导出与具名导出一致');
  assert.deepEqual(
    Object.keys(bannerMod.SMART_ERROR_BANNER_TEXTS.zh).sort(),
    Object.keys(bannerMod.SMART_ERROR_BANNER_TEXTS.en).sort(),
    '双语文案键位严格一致',
  );
  assert.equal(Object.keys(ERROR_CATEGORY_LABELS).length, 7, '必须覆盖全部 7 类异常');

  // 1) 普通文本 / 空值返回 null（零噪音）
  assert.equal(stub.render(Banner, { clipboardText: null, onDiagnose: () => {} }), null);
  assert.equal(stub.render(Banner, { clipboardText: '今天代码评审很顺利', onDiagnose: () => {} }), null);

  // 2) 命中带敏感凭据的报错日志（zh）
  const dirtyError = 'ERROR: 42703: column "org_id" does not exist (url=https://admin:s3cr3t@db.local/app token=acf_live_99887766)';
  let diagnosed = null;
  let dismissedCalls = 0;
  const propsZh = {
    clipboardText: dirtyError,
    locale: 'zh',
    onDiagnose: (prompt, detection) => {
      diagnosed = { prompt, detection };
    },
    onDismiss: () => {
      dismissedCalls += 1;
    },
  };

  const treeZh = stub.render(Banner, propsZh);
  const root = findByTestId(treeZh, 'smart-error-detector-banner')[0];
  assert.ok(root, '命中时渲染胶囊横幅');
  assert.equal(root.props.role, 'status');
  assert.equal(root.props['data-category'], 'database');
  assert.match(textOf(findByTestId(treeZh, 'smart-error-category-badge')[0]), /数据库报错/);
  assert.match(textOf(findByTestId(treeZh, 'smart-error-redaction-badge')[0]), /已自动脱敏 2 处敏感项/);
  assert.ok(!textOf(findByTestId(treeZh, 'smart-error-headline')[0]).includes('s3cr3t'));
  assert.ok(!textOf(findByTestId(treeZh, 'smart-error-headline')[0]).includes('acf_live_99887766'));

  // 点击一键诊断
  const diagnoseBtn = findByTestId(treeZh, 'smart-error-diagnose-btn')[0];
  assert.match(textOf(diagnoseBtn), /派数字员工诊断/);
  diagnoseBtn.props.onClick();
  assert.ok(diagnosed, '点击诊断必须触发 onDiagnose');
  assert.equal(diagnosed.detection.category, 'database');
  assert.equal(diagnosed.detection.redactionCount, 2);
  assert.equal(diagnosed.prompt, diagnosed.detection.suggestedPromptZh);
  assert.ok(!diagnosed.prompt.includes('s3cr3t'));

  // 点击忽略 → 同片段隐藏；切换到新报错 → 自动重新展示
  const dismissBtn = findByTestId(treeZh, 'smart-error-dismiss-btn')[0];
  dismissBtn.props.onClick();
  assert.equal(dismissedCalls, 1);
  assert.equal(stub.render(Banner, propsZh), null, '忽略后同片段不再展示');

  // 切换到英文 + 新报错（无凭据）
  const nextError = 'Container worker-2 exited with code 137';
  const treeEn = stub.render(Banner, {
    clipboardText: nextError,
    locale: 'en',
    onDiagnose: (prompt, detection) => {
      diagnosed = { prompt, detection };
    },
  });
  assert.ok(findByTestId(treeEn, 'smart-error-detector-banner')[0], '新异常片段到达时重新出现');
  assert.equal(findByTestId(treeEn, 'smart-error-redaction-badge').length, 0);
  assert.equal(findByTestId(treeEn, 'smart-error-local-badge').length, 1);
  assert.match(textOf(findByTestId(treeEn, 'smart-error-category-badge')[0]), /OOM \/ Exit 137/);
  findByTestId(treeEn, 'smart-error-diagnose-btn')[0].props.onClick();
  assert.equal(diagnosed.prompt, diagnosed.detection.suggestedPromptEn);

  // 未传 locale 时回落 getRendererLocale()
  currentLocale = 'en';
  stub.reset();
  const fallbackTree = stub.render(Banner, {
    clipboardText: nextError,
    onDiagnose: () => {},
  });
  assert.match(textOf(findByTestId(fallbackTree, 'smart-error-title')[0]), /Error log detected/);
});

test('设计系统与渲染守卫静态检查: 零 antd、零 transition-all、零硬编码色值、显式 prefers-reduced-motion 兼容', () => {
  const bannerSrc = readFileSync(BANNER_PATH, 'utf8');
  const detectorSrc = readFileSync(DETECTOR_PATH, 'utf8');

  assert.doesNotMatch(bannerSrc, /\b(?:antd|@ant-design\/(?:x|icons))\b/, '严禁引入 antd');
  assert.doesNotMatch(bannerSrc, /\btransition-all\b|transition\s*:\s*all\b/i, '严禁使用 transition-all / transition: all');
  assert.doesNotMatch(bannerSrc, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/, '严禁硬编码颜色值，必须走语义 CSS 变量');
  assert.doesNotMatch(bannerSrc, /eslint-disable/, '严禁内联 eslint-disable（noInlineConfig: true）');
  assert.doesNotMatch(detectorSrc, /eslint-disable/, '严禁内联 eslint-disable（noInlineConfig: true）');
  assert.match(bannerSrc, /motion-reduce:/, '显式尊重 prefers-reduced-motion');
  assert.match(bannerSrc, /bg-elevated|bg-subtle/, '使用桌面端语义表面令牌');
  assert.match(bannerSrc, /text-fg-primary|text-fg-secondary/, '使用桌面端语义前景令牌');
});

console.log(`smart-error-detector.selftest: all ${passed} test groups passed`);
