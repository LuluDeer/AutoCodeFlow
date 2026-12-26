/**
 * C8 员工会话导出（Markdown/JSON 到本机）自检 —— 纯 Node，不依赖 Electron/浏览器。
 *
 * 入口：node apps/executor-desktop/src/renderer/employee/employee-session-export.selftest.mjs
 *
 * 判据（每条都是"能红"的断言，不是走过场）：
 *  ① 段落顺序：Markdown 的 ## 段落严格为 对话 → 审批 → 产物 → 状态，且消息按 seq 升序。
 *  ② 审批纳入：grant/deny/pending 三种决定、scope（once/session/缺省）、理由与影响预览
 *     都出现在 Markdown 与 JSON 里；内部审批键（approvalKey）不泄漏。
 *  ③ 脱敏反证：同一份含敏感串（Windows/POSIX 本机路径、UNC、file://、sk-/ghp_/Bearer/JWT/
 *     私钥块/key=value/签名查询串、员工人设原文、产物签名直链）的输入，
 *     `redact:false` 时原串**确实出现**（证明夹具有效、规则不是永真），
 *     默认导出里**一个都不出现**，且占位符与 replacements 计数对得上。
 *  ④ 文件名纯函数：`employee-session-<id8>.md/.json`；非法字符/空值回落；不产生路径分隔符。
 *  ⑤ 空会话：无消息/无审批/无产物/无标题时仍有完整骨架与占位文案，不抛错、不伪造条目。
 *  ⑥ 下载路径：注入内存 document/Blob/URL 后走**真实** local-agent/api.ts 的
 *     downloadMarkdownFile / downloadJsonFile，断言 filename、MIME、内容与 URL 回收；
 *     无 DOM 时返回 ok:false 而不抛错。
 *  ⑦ 组件接线：用内存 React 替身调用真实按钮组件，断言文案由调用方注入、无 detail 时
 *     禁用、点击走真实下载并回调 onExported / onFailure。
 *  ⑧ 结构护栏：导出模块不读 provider/apiKey、不出现 href 字面量、产物直链字段不进文档。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function compileTs(file) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadTsModule(file, deps = {}) {
  const js = compileTs(file);
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-session-export selftest: 未注入依赖 ${spec}（来自 ${file}）`);
  });
  return mod.exports;
}

// ── 依赖：真实 local-agent/api.ts（不 stub 下载实现）───────────────────────
const i18nStub = { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' };
const followTexts = loadTsModule(resolve(here, '../local-agent/followup-texts.ts'), { '../i18n': i18nStub });
const localVm = loadTsModule(resolve(here, '../local-agent/view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(here, '../local-agent/context-budget.ts'), {}),
  './followup-texts': followTexts,
});
const localApi = loadTsModule(resolve(here, '../local-agent/api.ts'), {
  '../ipc-error': { ipcErrorMessage: (e) => (e instanceof Error ? e.message : String(e ?? '')) },
  './types': { RELAY_MODEL_ID: '__relay__' },
  './view-model': localVm,
  './workspace-dir-api': {},
});
// 反永真：确认真实 helper 被加载到了（不是空对象）。
assert.equal(typeof localApi.downloadMarkdownFile, 'function', '应加载到真实 downloadMarkdownFile');
assert.equal(typeof localApi.downloadJsonFile, 'function', '应加载到真实 downloadJsonFile');

const model = loadTsModule(resolve(here, 'model.ts'));
const X = loadTsModule(resolve(here, 'employee-session-export.ts'), {
  '../local-agent/api': localApi,
});

// ── 内存 document / Blob / URL（记录 anchor 下载）──────────────────────────
function installFakeDom() {
  const downloads = [];
  const revoked = [];
  let objectUrlSeq = 0;
  const createdBlobs = [];
  class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type ?? '';
      createdBlobs.push(this);
    }
    text() {
      return this.parts.map(String).join('');
    }
  }
  const doc = {
    body: { appendChild() {} },
    createElement(tag) {
      return {
        tag,
        attrs: {},
        download: '',
        style: {},
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        click() {
          downloads.push({ filename: this.download, href: this.attrs.href, blob: createdBlobs.at(-1) });
        },
        remove() {},
      };
    },
  };
  const urlApi = {
    createObjectURL(blob) {
      objectUrlSeq += 1;
      return `blob:fake/${objectUrlSeq}`;
    },
    revokeObjectURL(url) {
      revoked.push(url);
    },
  };
  const prev = {
    document: globalThis.document,
    Blob: globalThis.Blob,
    URL: globalThis.URL,
  };
  globalThis.document = doc;
  globalThis.Blob = FakeBlob;
  // 只替换 createObjectURL/revokeObjectURL，保留其它 URL 静态方法。
  globalThis.URL = Object.assign(Object.create(globalThis.URL ?? null), urlApi);
  return {
    downloads,
    revoked,
    restore() {
      globalThis.document = prev.document;
      globalThis.Blob = prev.Blob;
      globalThis.URL = prev.URL;
    },
  };
}

// ── 夹具 ──────────────────────────────────────────────────────────────────
const SESSION_ID = '7f3c9a2e-1b44-4c8d-9e0a-55b6d7c8e9f0';

const PERSONA = [
  '你是「小安」，一名资深运维工程师，说话简洁、先给结论再给证据。',
  '内部口径：遇到不确定的告警先查 runbook，不要臆测根因。',
].join('\n');

const SECRETS = {
  winPath: 'C:\\Users\\zou\\AppData\\Roaming\\AutoCodeFlow\\tokens.json',
  posixPath: '/Users/zou/project/AutoCodeFlow/.env.local',
  linuxPath: '/home/deploy/.ssh/id_ed25519',
  uncPath: '\\\\fileserver\\share\\财务\\薪资.xlsx',
  fileUrl: 'file:///Users/zou/Library/Keychains/login.keychain-db',
  openaiKey: 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWx',
  // 假凭据用拼接构造（运行时仍是同一串），避免源码里的字面量被 gitleaks 的
  // github-pat / jwt 规则当成真凭据命中（secret-scan job 扫新增提交）。
  ghToken: ['ghp', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join('_'),
  bearer: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6b3UifQ.c2lnbmF0dXJlLWhlcmU',
  jwt: ['eyJhbGciOiJSUzI1NiJ9', 'eyJyb2xlIjoiYWRtaW4ifQ', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.'),
  pem: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
  kv: 'api_key=supersecretvalue123456',
  password: 'password: hunter2hunter2',
  signedQuery: 'https://cdn.example.com/artifact.zip?exp=1799999999&sig=deadbeefcafebabe',
  artifactUrl: 'https://cdn.example.com/a/report.pdf?exp=1799999999&sig=abcdef0123456789',
  personaLine: PERSONA.split('\n')[0],
};

/** 一份"最脏"的会话：每条敏感串都放在会被导出的字段里。 */
function dirtyDetail() {
  return {
    session: {
      id: SESSION_ID,
      status: 'waiting_input',
      title: '排查告警时读到 C:\\Users\\zou\\AppData\\notes.txt',
      summary: `已定位到 /Users/zou/project/AutoCodeFlow/.env.local 并清理了 ${SECRETS.ghToken}`,
      errorMessage: '读取 /home/deploy/.ssh/id_ed25519 失败：password: hunter2hunter2',
      waitingFor: 'user_input',
      createdAt: '2026-01-02T03:00:00.000Z',
      lastActiveAt: '2026-01-02T03:05:00.000Z',
    },
    employee: { name: '小安', persona: PERSONA },
    steps: [
      {
        id: 'step-b',
        seq: 2,
        role: 'assistant',
        content: `已用 ${SECRETS.openaiKey} 调用模型，并把结果写到 ${SECRETS.posixPath}。\n原始人设：${SECRETS.personaLine}`,
        summary: null,
        createdAt: '2026-01-02T03:01:00.000Z',
      },
      {
        id: 'step-a',
        seq: 1,
        role: 'user',
        content: `帮我看看 ${SECRETS.winPath} 和 ${SECRETS.uncPath}，密钥是 api_key=supersecretvalue123456`,
        summary: null,
        createdAt: '2026-01-02T03:00:30.000Z',
      },
      {
        id: 'step-c',
        seq: 3,
        role: 'tool',
        content: `GET ${SECRETS.signedQuery} with ${SECRETS.bearer}\n文件：${SECRETS.fileUrl}\nJWT：${SECRETS.jwt}\n${SECRETS.pem}`,
        summary: null,
        createdAt: '2026-01-02T03:02:00.000Z',
      },
    ],
    toolCalls: [],
    childrenCount: 0,
    approvals: [
      {
        approvalKey: 'apk_internal_should_not_leak',
        sessionId: SESSION_ID,
        sessionTitle: 't',
        toolName: 'shell.exec',
        decision: 'grant',
        scope: 'session',
        reason: `用户批准读取 ${SECRETS.linuxPath}`,
        preview: `rm -rf ${SECRETS.winPath}`,
        createdAt: '2026-01-02T03:01:30.000Z',
        decidedAt: '2026-01-02T03:01:40.000Z',
      },
      {
        approvalKey: 'apk_internal_2',
        sessionId: SESSION_ID,
        toolName: 'http.fetch',
        decision: 'deny',
        scope: 'once',
        reason: '目标不可信',
        preview: `curl ${SECRETS.signedQuery}`,
        createdAt: '2026-01-02T03:02:30.000Z',
      },
      {
        approvalKey: 'apk_internal_3',
        sessionId: SESSION_ID,
        toolName: 'file.write',
        reason: '待处理',
        createdAt: '2026-01-02T03:03:00.000Z',
      },
    ],
    artifacts: [
      {
        id: 'art-1',
        executionId: 'exec-9f8e7d6c-1234',
        name: `report-${SECRETS.ghToken}.pdf`,
        sizeBytes: 2048,
        contentType: 'application/pdf',
        createdAt: '2026-01-02T03:04:00.000Z',
        downloadUrl: SECRETS.artifactUrl,
      },
    ],
  };
}

function cleanDetail() {
  return {
    session: {
      id: SESSION_ID,
      status: 'succeeded',
      title: '周报汇总',
      summary: '已生成周报',
      errorMessage: null,
      waitingFor: null,
      createdAt: '2026-01-02T03:00:00.000Z',
    },
    employee: { name: '小安', persona: PERSONA },
    steps: [
      { id: 's1', seq: 1, role: 'user', content: '把本周告警汇总成周报', summary: null, createdAt: '2026-01-02T03:00:10.000Z' },
      { id: 's2', seq: 2, role: 'assistant', content: '已完成，见产物 report.pdf。', summary: null, createdAt: '2026-01-02T03:00:20.000Z' },
    ],
    toolCalls: [],
    childrenCount: 1,
    approvals: [
      {
        approvalKey: 'apk_x',
        toolName: 'shell.exec',
        decision: 'grant',
        scope: 'once',
        reason: '只读查询',
        preview: 'kubectl get pods -n prod',
        createdAt: '2026-01-02T03:00:15.000Z',
      },
    ],
    artifacts: [
      {
        id: 'art-1',
        executionId: 'exec-9f8e7d6c-1234',
        name: 'report.pdf',
        sizeBytes: 2048,
        contentType: 'application/pdf',
        createdAt: '2026-01-02T03:00:25.000Z',
        downloadUrl: 'https://cdn.example.com/r.pdf?sig=x',
      },
    ],
  };
}

// ── 断言小工具 ─────────────────────────────────────────────────────────────
let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, msg) {
  assert.deepEqual(actual, expected, msg);
}
/** 顺序执行（含异步用例）：任一条失败立即抛出并打印用例名。 */
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

/** 段落标题按出现顺序抽取（`## ` 二级标题）。 */
function headings(markdown) {
  return [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
}

// ── ① 段落顺序 + 消息顺序 ──────────────────────────────────────────────────
await test('段落顺序：对话 → 审批 → 产物 → 状态；消息按 seq 升序', () => {
  const md = X.employeeSessionMarkdown(cleanDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(headings(md), ['对话', '审批', '产物', '状态'], '二级标题顺序必须是 对话/审批/产物/状态');
  check(md.startsWith('# 周报汇总\n'), '一级标题取会话标题');
  check(md.includes(`- 会话 ID：\`${SESSION_ID}\``), '概要含会话 id');
  check(md.includes('- 员工：小安'), '概要含员工名');
  check(md.includes('- 状态：成功（succeeded）'), '概要含状态（中文标签 + 原始码）');
  check(md.includes('- 创建时间：2026-01-02T03:00:00.000Z'), '概要含创建时间');
  check(md.includes('- 导出时间：2026-01-02T04:00:00.000Z'), '概要含注入的导出时间');
  // 消息顺序：夹具故意把 seq=2 放前面，导出必须按 seq 排。
  const dirtyMd = X.employeeSessionMarkdown(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  const first = dirtyMd.indexOf('### 1. 用户');
  const second = dirtyMd.indexOf('### 2. 助手');
  const third = dirtyMd.indexOf('### 3. 工具');
  check(first > 0 && second > first && third > second, '消息必须按 seq 升序编号渲染');
  check(dirtyMd.includes('### 1. 用户 · 2026-01-02T03:00:30.000Z'), '消息标题带角色与时间');
  // 段落块自身有序：对话块 < 审批块 < 产物块 < 状态块
  const pos = ['## 对话', '## 审批', '## 产物', '## 状态'].map((h) => dirtyMd.indexOf(h));
  check(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), '段落物理顺序正确');
  // 状态区列出计数
  check(md.includes('- 消息数：2') && md.includes('- 审批数：1') && md.includes('- 产物数：1'), '状态区含计数');
  check(md.includes('- 子会话：1'), '状态区含子会话数');
  check(md.includes('- 摘要：已生成周报'), '状态区含摘要');
  check(md.endsWith('\n'), '文档以换行结尾');
});

await test('Markdown 纯函数确定性：同输入同输出，且不改写入参', () => {
  const detail = dirtyDetail();
  const snapshot = JSON.stringify(detail);
  const a = X.employeeSessionMarkdown(detail, { exportedAt: '2026-01-02T04:00:00.000Z' });
  const b = X.employeeSessionMarkdown(detail, { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(a === b, '同输入必须同输出');
  check(JSON.stringify(detail) === snapshot, '导出不得改写入参');
  check(detail.steps[0].id === 'step-b', '入参 steps 顺序不变（排序在副本上做）');
});

// ── ② 审批纳入 ────────────────────────────────────────────────────────────
await test('审批纳入：grant/deny/pending、scope、理由、预览', () => {
  const md = X.employeeSessionMarkdown(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(md.includes('### 1. shell.exec'), '审批 1 工具名');
  check(md.includes('决定：批准（grant）· 作用域：本会话（session）'), 'grant + session scope 呈现');
  check(md.includes('### 2. http.fetch'), '审批 2 工具名');
  check(md.includes('决定：拒绝（deny）· 作用域：仅此一次（once）'), 'deny + once scope 呈现');
  check(md.includes('### 3. file.write'), '审批 3 工具名');
  check(md.includes('决定：待决（pending）· 作用域：（未记录）'), '缺省决定=pending、缺省 scope 明说未记录');
  check(md.includes('  - 理由：目标不可信'), 'deny 理由');
  check(md.includes('  - 影响预览：kubectl') || md.includes('  - 影响预览：'), '影响预览行');
  check(md.includes('  - 申请时间：2026-01-02T03:01:30.000Z'), '申请时间');
  check(md.includes('  - 决定时间：2026-01-02T03:01:40.000Z'), '决定时间');
  check(!md.includes('apk_internal'), '内部审批键不得进入导出文档');
  const json = X.employeeSessionJson(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(json.approvals.map((a) => a.decision), ['grant', 'deny', 'pending'], 'JSON 审批决定序列');
  eq(json.approvals.map((a) => a.scope), ['session', 'once', null], 'JSON 审批 scope 序列');
  eq(json.approvals[1].reason, '目标不可信', 'JSON 审批理由');
  eq(json.approvals[2].decisionLabel, '待决', 'JSON 审批中文标签');
  eq(json.approvals[2].scopeLabel, '（未记录）', 'JSON 缺省 scope 标签');
  check(!('approvalKey' in json.approvals[0]), 'JSON 审批行不带 approvalKey');
});

await test('审批缺省（字段缺失/非法值）不伪造：非法 decision 归 pending、非法 scope 归 null', () => {
  const view = X.employeeSessionView({
    session: { id: 's', status: 'running', title: null, summary: null, errorMessage: null, waitingFor: null },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
    approvals: [{ toolName: 't', decision: 'maybe', scope: 'forever' }, { toolName: '' }],
    artifacts: [],
  }, { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(view.approvals[0].decision, 'pending', '非法 decision → pending');
  eq(view.approvals[0].scope, null, '非法 scope → null');
  eq(view.approvals[1].toolName, '', '空工具名原样留空，由渲染层给占位');
  const md = X.employeeSessionMarkdown({
    session: { id: 's', status: 'running', title: null, summary: null, errorMessage: null, waitingFor: null },
    steps: [], toolCalls: [], childrenCount: 0,
    approvals: [{ toolName: '' }], artifacts: [],
  }, { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(md.includes('### 1. （未记录）'), '空工具名渲染为占位而非空标题');
});

// ── ③ 脱敏反证（核心）──────────────────────────────────────────────────────
await test('脱敏反证：敏感串在 redact:false 时确实出现（夹具有效、规则非永真）', () => {
  const rawMd = X.employeeSessionMarkdown(dirtyDetail(), { redact: false, exportedAt: '2026-01-02T04:00:00.000Z' });
  const rawJson = JSON.stringify(X.employeeSessionJson(dirtyDetail(), { redact: false, exportedAt: '2026-01-02T04:00:00.000Z' }));
  const mustAppearRaw = [
    SECRETS.winPath, SECRETS.posixPath, SECRETS.linuxPath, SECRETS.uncPath, SECRETS.fileUrl,
    SECRETS.openaiKey, SECRETS.ghToken, SECRETS.jwt, SECRETS.kv, SECRETS.password, SECRETS.signedQuery,
    SECRETS.personaLine,
  ];
  for (const s of mustAppearRaw) {
    check(rawMd.includes(s), `redact:false 的 Markdown 应原样含敏感串：${s.slice(0, 28)}…`);
  }
  check(rawJson.includes(SECRETS.openaiKey), 'redact:false 的 JSON 应原样含凭据');
  // downloadUrl 是签名直链，**任何模式**都不进导出视图（只留 hasDownloadUrl）；此处反证它确实不出现。
  check(!rawJson.includes(SECRETS.artifactUrl), 'redact:false 的 JSON 也不导出产物签名直链');
  check(X.employeeSessionView(dirtyDetail(), { redact: false }).redaction.enabled === false, 'redaction.enabled=false');
});

await test('脱敏反证：默认导出不含任何敏感原串（Markdown + JSON）', () => {
  const md = X.employeeSessionMarkdown(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  const jsonText = JSON.stringify(X.employeeSessionJson(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' }));
  const mustNotAppear = [
    SECRETS.winPath, SECRETS.posixPath, SECRETS.linuxPath, SECRETS.uncPath, SECRETS.fileUrl,
    SECRETS.openaiKey, SECRETS.ghToken, SECRETS.bearer, SECRETS.jwt, SECRETS.kv, SECRETS.password,
    SECRETS.signedQuery, SECRETS.artifactUrl, SECRETS.personaLine,
    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'hunter2', 'supersecretvalue', 'deadbeef', 'abcdef0123456789',
    'C:\\Users', '/Users/zou', '/home/deploy', '\\\\fileserver', 'file:///',
  ];
  for (const s of mustNotAppear) {
    check(!md.includes(s), `默认 Markdown 不应含敏感串：${s.slice(0, 32)}…`);
    check(!jsonText.includes(s), `默认 JSON 不应含敏感串：${s.slice(0, 32)}…`);
  }
  // 人设原文整段不进 JSON 结构（employee 只有 name）
  const view = X.employeeSessionJson(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(Object.keys(view.employee), ['name'], 'employee 结构只允许 name');
  eq(view.employee.name, '小安', '名字保留');
  check(!('persona' in view.employee), 'persona 字段不存在');
  check(!jsonText.includes('资深运维工程师'), '人设描述不进导出');
  // 占位符确实被用上（不是"整段删掉导致误以为脱敏"）
  check(md.includes(X.PATH_PLACEHOLDER), 'Markdown 含路径占位符');
  check(md.includes(X.SECRET_PLACEHOLDER), 'Markdown 含凭据占位符');
  check(md.includes(X.PERSONA_PLACEHOLDER), 'Markdown 含人设占位符');
  check(view.redaction.enabled === true && view.redaction.replacements > 0, 'redaction 计数 > 0');
});

await test('脱敏细节：占位符/计数/标点保留/正常文本不被误伤', () => {
  const r = (s) => X.redactExportText(s);
  eq(r('读取 C:\\Users\\zou\\a.txt 失败'), `读取 ${X.PATH_PLACEHOLDER} 失败`, 'Windows 路径替换');
  eq(r('见 /Users/zou/x/y.md，然后继续'), `见 ${X.PATH_PLACEHOLDER}，然后继续`, 'POSIX 路径替换且保留中文逗号');
  eq(r('path=/home/deploy/.ssh/id_rsa.'), `path=${X.PATH_PLACEHOLDER}.`, '末尾句点保留');
  eq(r(`token ${SECRETS.openaiKey} ok`), `token ${X.SECRET_PLACEHOLDER} ok`, 'sk- 前缀替换');
  eq(r('Authorization: Bearer abcdefghijklmnop'), `Authorization: ${X.SECRET_PLACEHOLDER}`, 'Bearer 替换');
  eq(r('api_key=abcdef123456'), X.SECRET_PLACEHOLDER, 'key=value 替换');
  // 正常内容不误伤
  eq(r('src/renderer/employee/api.ts'), 'src/renderer/employee/api.ts', '相对路径不是本机路径，保留');
  eq(r('https://example.com/docs/guide'), 'https://example.com/docs/guide', '普通 URL 不被盘符规则误伤');
  eq(r('任务已完成，耗时 3.2s。'), '任务已完成，耗时 3.2s。', '普通中文文本原样');
  eq(r(''), '', '空串');
  eq(X.redactExportText(null), '', 'null → 空串');
  // 人设整段抹除（含多行）
  const persona = '你是「小安」，资深运维。\n第二条内部口径：先查 runbook。';
  const out = X.redactExportText(`模型说：${persona}\n结束`, { personaTexts: [persona] });
  check(!out.includes('资深运维') && !out.includes('先查 runbook'), '人设多行均被抹除');
  check(out.includes(X.PERSONA_PLACEHOLDER), '人设占位符出现');
  // 人设过短的行不参与抹除（避免"你是"这类误伤正常文本）
  const shortPersona = X.redactExportText('你是助手，请回答', { personaTexts: ['你是'] });
  eq(shortPersona, '你是助手，请回答', '短人设行不抹除，避免误伤');
});

await test('脱敏：产物签名直链只留 hasDownloadUrl，不进任何导出文本', () => {
  const view = X.employeeSessionJson(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(view.artifacts.length, 1, '产物 1 条');
  eq(view.artifacts[0].hasDownloadUrl, true, 'hasDownloadUrl 反映有直链');
  check(!('downloadUrl' in view.artifacts[0]), 'JSON 产物行不含 downloadUrl 字段');
  eq(view.artifacts[0].executionId, 'exec-9f8e7d6c-1234', 'executionId 保留');
  check(view.artifacts[0].name.startsWith('report-'), '产物名保留（凭据部分已抹）');
  check(view.artifacts[0].name.includes(X.SECRET_PLACEHOLDER), '产物名里的 ghp_ 被抹');
  const md = X.employeeSessionMarkdown(dirtyDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(md.includes('执行 ID：exec-9f8e7d6c-1234'), 'Markdown 产物行含执行 ID');
  check(md.includes('2.0 KB'), 'Markdown 产物行含大小');
  check(md.includes('application/pdf'), 'Markdown 产物行含 MIME');
  check(!md.includes(SECRETS.artifactUrl), 'Markdown 不含产物签名直链');
  check(!md.includes('/a/report.pdf'), 'Markdown 不含产物直链的路径片段');
});

await test('脱敏：可选字段（员工名/时间戳/状态）也过规则，不成为漏网通道', () => {
  const detail = {
    session: {
      id: 's1',
      status: `running ${SECRETS.openaiKey}`,
      title: null,
      summary: null,
      errorMessage: null,
      waitingFor: null,
      createdAt: `2026-01-02T03:00:00.000Z ${SECRETS.posixPath}`,
    },
    employee: { name: `小安 ${SECRETS.winPath}`, persona: null },
    steps: [
      {
        id: 'x',
        seq: 1,
        role: 'user',
        content: 'hi',
        summary: null,
        createdAt: `2026-01-02T03:00:10.000Z ${SECRETS.kv}`,
      },
    ],
    toolCalls: [],
    childrenCount: 0,
    approvals: [
      {
        toolName: 't',
        decision: 'grant',
        scope: 'once',
        createdAt: `2026-01-02T03:00:20.000Z ${SECRETS.linuxPath}`,
      },
    ],
    artifacts: [
      {
        name: 'a.txt',
        executionId: 'e',
        sizeBytes: 1,
        contentType: 'text/plain',
        createdAt: `2026-01-02T03:00:30.000Z ${SECRETS.uncPath}`,
      },
    ],
  };
  const view = X.employeeSessionJson(detail, { exportedAt: '2026-01-02T04:00:00.000Z' });
  const raw = JSON.stringify(view);
  for (const s of [SECRETS.openaiKey, SECRETS.winPath, SECRETS.posixPath, SECRETS.kv, SECRETS.linuxPath, SECRETS.uncPath]) {
    check(!raw.includes(s), `可选字段漏出敏感串：${s.slice(0, 24)}…`);
  }
  check(view.employee.name.includes(X.PATH_PLACEHOLDER), '员工名中的路径被替换');
  check(view.session.createdAt.includes(X.PATH_PLACEHOLDER), '会话时间戳里的路径被替换');
  check(view.messages[0].at.includes(X.SECRET_PLACEHOLDER), '消息时间戳里的凭据被替换');
  check(view.approvals[0].createdAt.includes(X.PATH_PLACEHOLDER), '审批时间戳里的路径被替换');
  check(view.artifacts[0].createdAt.includes(X.PATH_PLACEHOLDER), '产物时间戳里的路径被替换');
});

// ── ④ 文件名纯函数 ─────────────────────────────────────────────────────────
await test('文件名纯函数：employee-session-<id8>.md/.json', () => {
  eq(X.employeeSessionExportFileName(SESSION_ID), 'employee-session-7f3c9a2e.md', '默认 markdown 扩展名');
  eq(X.employeeSessionExportFileName(SESSION_ID, 'markdown'), 'employee-session-7f3c9a2e.md', 'markdown');
  eq(X.employeeSessionExportFileName(SESSION_ID, 'json'), 'employee-session-7f3c9a2e.json', 'json');
  eq(X.employeeSessionExportFileName('short'), 'employee-session-short.md', '不足 8 位原样');
  eq(X.employeeSessionExportFileName(''), 'employee-session-session.md', '空 id 回落 session');
  eq(X.employeeSessionExportFileName(null, 'json'), 'employee-session-session.json', 'null id 回落');
  eq(X.employeeSessionExportFileName('../../etc/passwd'), 'employee-session-etcpassw.md', '路径分隔符被剔除');
  eq(X.employeeSessionExportFileName('a b/c.d'), 'employee-session-abcd.md', '空白与点被剔除');
  const name = X.employeeSessionExportFileName('../../x');
  check(!name.includes('/') && !name.includes('\\') && !name.includes('..'), '文件名不含路径成分');
  check(/^employee-session-[A-Za-z0-9_-]+\.(md|json)$/.test(name), '文件名形态受控');
  // 未知 format 回退 md（不产生任意扩展名）
  eq(X.employeeSessionExportFileName(SESSION_ID, 'exe'), 'employee-session-7f3c9a2e.md', '未知格式回退 md');
});

// ── ⑤ 空会话 ───────────────────────────────────────────────────────────────
await test('空会话：完整骨架 + 占位文案，不抛错、不伪造条目', () => {
  const empty = {
    session: { id: '', status: '', title: null, summary: null, errorMessage: null, waitingFor: null },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
  };
  const md = X.employeeSessionMarkdown(empty, { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(headings(md), ['对话', '审批', '产物', '状态'], '空会话仍有四段骨架');
  check(md.includes('（本会话没有消息）'), '对话空占位');
  check(md.includes('（无审批记录）'), '审批空占位');
  check(md.includes('（无产物）'), '产物空占位');
  check(md.includes('- 消息数：0') && md.includes('- 审批数：0') && md.includes('- 产物数：0'), '计数为 0');
  check(md.includes('- 员工：（未记录）'), '员工缺失给占位');
  check(md.includes('- 状态：未知（unknown）'), '空状态归 unknown');
  check(md.startsWith('# 员工会话\n'), '空标题 + 空 id 时标题回落「员工会话」');
  const view = X.employeeSessionJson(empty, { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(view.messages, [], '空消息数组');
  eq(view.approvals, [], '空审批数组');
  eq(view.artifacts, [], '空产物数组');
  eq(view.employee.name, null, '员工名 null');
  check(view.redaction.replacements === 0, '空会话无需脱敏计数');
  // null / undefined / 缺字段都不抛
  check(X.employeeSessionMarkdown(null).startsWith('# 员工会话'), 'null detail 不抛');
  check(X.employeeSessionMarkdown(undefined).includes('（本会话没有消息）'), 'undefined detail 不抛');
  const bare = X.employeeSessionJson({ session: { id: 'only-id', status: 'running', title: null, summary: null, errorMessage: null, waitingFor: null }, steps: [], toolCalls: [], childrenCount: 0 });
  eq(bare.messages, [], '缺 approvals/artifacts 字段安全为空');
  check(typeof bare.exportedAt === 'string' && bare.exportedAt.length > 0, '未注入 exportedAt 时用当前时间');
  // 标题只用 id 前 8 位（不暴露完整 id 作标题）
  check(X.employeeSessionMarkdown({ ...empty, session: { ...empty.session, id: SESSION_ID } }).startsWith('# 员工会话 7f3c9a2e\n'), '无标题时用 id 前 8 位');
});

// ── ⑥ JSON 结构可序列化 ────────────────────────────────────────────────────
await test('JSON 导出：结构稳定、可 round-trip、format/version 标记', () => {
  const view = X.employeeSessionJson(cleanDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  const roundTrip = JSON.parse(JSON.stringify(view));
  eq(roundTrip, view, 'JSON round-trip 无损（无 undefined/函数/Date）');
  eq(view.format, 'auto-code-flow-employee-session', 'format 标记');
  eq(view.version, 1, 'version');
  eq(view.exportedAt, '2026-01-02T04:00:00.000Z', 'exportedAt');
  eq(view.session.id, SESSION_ID, 'session.id');
  eq(view.session.statusLabel, '成功', 'session.statusLabel');
  eq(view.messages.map((m) => [m.index, m.seq, m.role, m.roleLabel]), [
    [1, 1, 'user', '用户'],
    [2, 2, 'assistant', '助手'],
  ], 'messages 结构');
  eq(view.messages[1].text, '已完成，见产物 report.pdf。', 'messages 文本');
  eq(view.artifacts[0].executionId, 'exec-9f8e7d6c-1234', 'artifact.executionId');
  eq(view.session.childrenCount, 1, 'childrenCount');
  check(view.redaction.replacements === 0, '干净输入无替换计数');
  // Markdown 与 JSON 共用同一事实源：正文文本一致
  const md = X.employeeSessionMarkdown(cleanDetail(), { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(md.includes(view.messages[0].text) && md.includes(view.messages[1].text), 'Markdown 正文含 JSON 同款消息文本');
});

// ── ⑦ 下载路径（真实 local-agent helper）───────────────────────────────────
await test('下载 Markdown：走真实 downloadMarkdownFile，文件名/ MIME / 内容 / URL 回收', () => {
  const dom = installFakeDom();
  try {
    const result = X.downloadEmployeeSessionExport(cleanDetail(), 'markdown', { exportedAt: '2026-01-02T04:00:00.000Z' });
    eq(result, { ok: true, filename: 'employee-session-7f3c9a2e.md', format: 'markdown' }, '返回值');
    eq(dom.downloads.length, 1, '触发一次 anchor 下载');
    eq(dom.downloads[0].filename, 'employee-session-7f3c9a2e.md', 'anchor.download 为纯函数文件名');
    check(dom.downloads[0].href.startsWith('blob:'), 'anchor.href 是 objectURL');
    eq(dom.downloads[0].blob.type, 'text/markdown;charset=utf-8', 'Blob MIME 与 local-agent 先例一致');
    const text = dom.downloads[0].blob.text();
    check(text.startsWith('# 周报汇总\n'), 'Blob 内容为 Markdown 文档');
    check(text.includes('## 审批') && text.includes('## 产物'), 'Blob 内容含全部段落');
    check(!text.includes('sk-') && !text.includes('/Users/zou'), '下载内容已脱敏');
    // revoke 在 setTimeout(1000) 里：等一轮宏任务再断言
    return new Promise((resolvePromise, reject) => {
      setTimeout(() => {
        try {
          eq(dom.revoked.length, 1, 'objectURL 被回收');
          eq(dom.revoked[0], dom.downloads[0].href, '回收的是刚创建的 URL');
          resolvePromise();
        } catch (err) {
          reject(err);
        } finally {
          dom.restore();
        }
      }, 1100);
    });
  } catch (err) {
    dom.restore();
    throw err;
  }
});

await test('下载 JSON：走真实 downloadJsonFile，内容可解析且已脱敏', () => {
  const dom = installFakeDom();
  try {
    const result = X.downloadEmployeeSessionExport(dirtyDetail(), 'json', { exportedAt: '2026-01-02T04:00:00.000Z' });
    eq(result, { ok: true, filename: 'employee-session-7f3c9a2e.json', format: 'json' }, '返回值');
    eq(dom.downloads.length, 1, '触发一次 anchor 下载');
    eq(dom.downloads[0].filename, 'employee-session-7f3c9a2e.json', 'anchor.download');
    eq(dom.downloads[0].blob.type, 'application/json', 'Blob MIME 与 local-agent 先例一致');
    const raw = dom.downloads[0].blob.text();
    const parsed = JSON.parse(raw);
    eq(parsed.format, 'auto-code-flow-employee-session', '可解析且 format 正确');
    eq(parsed.messages.length, 3, '3 条消息');
    check(!raw.includes(SECRETS.openaiKey) && !raw.includes(SECRETS.winPath) && !raw.includes(SECRETS.artifactUrl), '下载的 JSON 已脱敏');
    check(!raw.includes('资深运维工程师'), '下载的 JSON 不含人设原文');
  } finally {
    dom.restore();
  }
});

await test('无 DOM（主进程/selftest 环境）：两种格式都返回 ok:false，不抛错', () => {
  check(typeof globalThis.document === 'undefined', '前提：本进程无 document');
  const md = X.downloadEmployeeSessionExport(cleanDetail(), 'markdown');
  eq(md, { ok: false, filename: 'employee-session-7f3c9a2e.md', format: 'markdown' }, 'Markdown 无 DOM 不抛');
  const json = X.downloadEmployeeSessionExport(cleanDetail(), 'json');
  eq(json, { ok: false, filename: 'employee-session-7f3c9a2e.json', format: 'json' }, 'JSON 无 DOM 不抛');
  const empty = X.downloadEmployeeSessionExport(null, 'markdown');
  eq(empty.ok, false, '空 detail 无 DOM 也不抛');
  eq(empty.filename, 'employee-session-session.md', '空 detail 文件名回落');
});

// ── ⑧ 组件接线（内存 React 替身）──────────────────────────────────────────
function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true);
  return { type, props: { ...(props ?? {}), children: flat } };
}
const reactStub = { __esModule: true, createElement, Fragment: 'Fragment' };
// esModuleInterop 的 __importDefault 对 __esModule 模块直接取 .default。
reactStub.default = reactStub;
const uiStub = createUiStub(createElement);
const lucideStub = createLucideStub(createElement);
const ButtonMod = loadTsModule(resolve(here, 'employee-session-export-button.tsx'), {
  react: reactStub,
  '../ui': uiStub,
  'lucide-react': lucideStub,
  './employee-session-export': X,
});
const ExportButton = ButtonMod.EmployeeSessionExportButton;

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  return (node.props?.children ?? []).map(textOf).filter(Boolean).join(' ');
}
function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.type === uiStub.Button || (typeof node.type === 'function' && node.type.name === 'Button')) out.push(node);
  for (const child of node.props?.children ?? []) findButtons(child, out);
  return out;
}

await test('按钮组件：文案调用方注入、无 detail 禁用、点击走真实下载并回调', () => {
  // 无 detail → 两个按钮都禁用（只传 label 时一个）
  const disabledTree = ExportButton({ detail: null, label: '导出 Markdown', jsonLabel: '导出 JSON' });
  const disabledBtns = findButtons(disabledTree);
  eq(disabledBtns.length, 2, '传 jsonLabel 渲染两个按钮');
  check(disabledBtns.every((b) => b.props.disabled === true), '无 detail 时禁用');
  eq(textOf(disabledBtns[0]), '导出 Markdown', 'Markdown 按钮文案来自调用方');
  eq(textOf(disabledBtns[1]), '导出 JSON', 'JSON 按钮文案来自调用方');
  // 只传 label → 一个按钮（最小接线）
  eq(findButtons(ExportButton({ detail: cleanDetail(), label: '导出' })).length, 1, '不传 jsonLabel 只渲染一个');
  // 源码不硬编码中文文案（只允许导出文档正文里的中文，UI 文案全部注入）
  const src = readFileSync(resolve(here, 'employee-session-export-button.tsx'), 'utf8');
  check(!/label:\s*'[^']*[\u4e00-\u9fff]/.test(src), '组件不硬编码中文 label 默认值');
  check(src.includes("from './employee-session-export'"), '组件引用同切片纯函数模块');

  const dom = installFakeDom();
  try {
    const exported = [];
    const failures = [];
    const tree = ExportButton({
      detail: cleanDetail(),
      label: '导出 Markdown',
      jsonLabel: '导出 JSON',
      onExported: (r) => exported.push(r),
      onFailure: (f) => failures.push(f),
      options: { exportedAt: '2026-01-02T04:00:00.000Z' },
    });
    const btns = findButtons(tree);
    check(btns.every((b) => b.props.disabled === false), '有 detail 时可用');
    btns[0].props.onClick();
    eq(dom.downloads.length, 1, '点 Markdown 触发一次下载');
    eq(dom.downloads[0].filename, 'employee-session-7f3c9a2e.md', 'Markdown 文件名');
    btns[1].props.onClick();
    eq(dom.downloads.length, 2, '点 JSON 触发第二次下载');
    eq(dom.downloads[1].filename, 'employee-session-7f3c9a2e.json', 'JSON 文件名');
    eq(exported.length, 2, 'onExported 回调两次');
    eq(exported.map((r) => r.ok), [true, true], '两次都成功');
    eq(failures.length, 0, '无失败回调');
    // 审批/产物由 props 传入时被合并进导出
    dom.downloads.length = 0;
    const withExtras = ExportButton({
      detail: { session: cleanDetail().session, steps: cleanDetail().steps, toolCalls: [], childrenCount: 0 },
      approvals: cleanDetail().approvals,
      artifacts: cleanDetail().artifacts,
      employee: { name: '小安', persona: PERSONA },
      label: '导出',
      options: { exportedAt: '2026-01-02T04:00:00.000Z' },
    });
    findButtons(withExtras)[0].props.onClick();
    const text = dom.downloads[0].blob.text();
    check(text.includes('## 审批') && text.includes('shell.exec'), 'props 传入的审批进入导出');
    check(text.includes('report.pdf') && text.includes('exec-9f8e7d6c-1234'), 'props 传入的产物进入导出');
    check(!text.includes('资深运维工程师'), 'props 传入的人设原文被抹除');
  } finally {
    dom.restore();
  }
  // 无 DOM：onFailure 收到格式，不抛错
  const failures = [];
  const tree = ExportButton({
    detail: cleanDetail(),
    label: '导出 Markdown',
    jsonLabel: '导出 JSON',
    onFailure: (f) => failures.push(f),
  });
  findButtons(tree)[0].props.onClick();
  findButtons(tree)[1].props.onClick();
  eq(failures, ['markdown', 'json'], '无 DOM 时 onFailure 收到格式');
});

// ── ⑨ 结构护栏 ─────────────────────────────────────────────────────────────
await test('结构护栏：不读 provider/apiKey、无 href 字面量、复用 local-agent 下载 helper', () => {
  const src = readFileSync(resolve(here, 'employee-session-export.ts'), 'utf8');
  check(!/apiKey|provider|localStorage|sessionStorage|electronAPI/.test(src), '导出模块不触碰 provider/apiKey/存储/桥');
  check(!/setAttribute\(\s*['"]href['"]/.test(src), '不自行拼 href 属性（复用 local-agent helper）');
  check(src.includes("from '../local-agent/api'"), '复用 local-agent/api 的下载先例');
  check(src.includes('downloadMarkdownFile(') && src.includes('downloadJsonFile('), '两格式都走既有 helper');
  check(!src.includes('fetch(') && !src.includes('XMLHttpRequest'), '导出不发网络请求（本机生成）');
  // 导出模块只依赖 local-agent/api 与 model 的类型（不反向依赖 UI/组件）
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  eq(imports, ['../local-agent/api', './model'], '依赖面受控');
  // 模型结构兼容性：真实 normalizeSessionDetail 产物可直接喂给导出纯函数
  const normalized = model.normalizeSessionDetail({
    session: { id: SESSION_ID, status: 'succeeded', title: 'T', summary: null, errorMessage: null, waitingFor: null },
    steps: [{ id: 'x', seq: 2, role: 'assistant', content: 'B', createdAt: null }, { id: 'y', seq: 1, role: 'user', content: 'A', createdAt: null }],
    toolCalls: [],
    children: [],
  });
  check(normalized !== null, 'normalizeSessionDetail 正常');
  const md = X.employeeSessionMarkdown(normalized, { exportedAt: '2026-01-02T04:00:00.000Z' });
  check(md.indexOf('A') < md.indexOf('B'), 'SessionDetailView 直接传入可用');
  const approved = model.normalizePendingApprovals({ items: [{ approvalKey: 'k', sessionId: SESSION_ID, toolName: 'shell.exec', reason: 'r', preview: 'p', createdAt: null }], total: 1 }, SESSION_ID);
  const withApprovals = X.employeeSessionJson({ ...normalized, approvals: approved, artifacts: [{ id: 'a', executionId: 'e', name: 'n.txt', sizeBytes: 1, contentType: 'text/plain', createdAt: null, downloadUrl: 'https://x/y?sig=1' }] }, { exportedAt: '2026-01-02T04:00:00.000Z' });
  eq(withApprovals.approvals.length, 1, 'PendingApprovalView[] 结构兼容');
  eq(withApprovals.approvals[0].decision, 'pending', 'PendingApprovalView 无 decision → pending');
  eq(withApprovals.artifacts[0].executionId, 'e', 'EmployeeArtifactView 结构兼容');
});

// ── ②b C9：已决审批的导出补全（处置人 + 超时决定） ──────────────────────────
await test('C9：审批段带处置人、expired 独立成「已超时」，且不带审批键', () => {
  const detail = {
    session: { id: SESSION_ID, status: 'succeeded', title: 'T', summary: '', errorMessage: '', waitingFor: '' },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
    approvals: [
      // 历史读面（session-approval-history-view）合并出来的行：多带 approvalKey。
      { approvalKey: 'apr-1', toolName: 'update_task', decision: 'grant', scope: 'once', reason: 'r', createdAt: '2026-01-02T03:00:00.000Z', decidedAt: '2026-01-02T03:01:00.000Z', decidedBy: 'u1' },
      { approvalKey: 'apr-2', toolName: 'notify.send', decision: 'expired', scope: 'session', reason: 'r2', createdAt: '2026-01-02T03:02:00.000Z', decidedBy: null },
    ],
    artifacts: [],
  };
  const md = X.employeeSessionMarkdown(detail, { exportedAt: '2026-01-02T05:00:00.000Z' });
  check(md.includes('处置人：u1'), '处置人进 Markdown 审批段');
  check(md.includes('决定：已超时（expired）'), 'expired 有独立中文标签，不写成待决');
  check(!md.includes('apr-1') && !md.includes('apr-2'), '审批键不因新增字段而泄漏');
  // 未记录处置人时不写空的「处置人：」行（留白会被读成「系统批的」）。
  eq((md.match(/处置人：/g) ?? []).length, 1, '缺 decidedBy 的行不输出处置人行');

  const json = X.employeeSessionJson(detail, { exportedAt: '2026-01-02T05:00:00.000Z' });
  eq(json.approvals.map((a) => a.decision), ['grant', 'expired'], 'JSON 决定序列');
  eq(json.approvals.map((a) => a.decisionLabel), ['批准', '已超时'], 'JSON 中文标签');
  eq(json.approvals[0].decidedBy, 'u1', 'JSON 带处置人');
  eq(json.approvals[1].decidedBy, '', '缺处置人 → 空串（未记录）');
  check(!('approvalKey' in json.approvals[0]), 'JSON 审批行仍不带 approvalKey');
});

await test('C9：非法/未知 decision 仍回落 pending（向后兼容旧调用方）', () => {
  const view = X.employeeSessionView({
    session: { id: SESSION_ID, status: 'succeeded', title: '', summary: '', errorMessage: '', waitingFor: '' },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
    approvals: [{ toolName: 't', decision: 'maybe', decidedBy: 'u9' }],
  }, { exportedAt: '2026-01-02T05:00:00.000Z' });
  eq(view.approvals[0].decision, 'pending', '未知 decision → pending');
  eq(view.approvals[0].decidedBy, 'u9', '处置人原样保留（旧调用方也能带）');
});

// ── 汇总 ──────────────────────────────────────────────────────────────────
console.log(`employee-session-export selftest: ${passed} passed`);
