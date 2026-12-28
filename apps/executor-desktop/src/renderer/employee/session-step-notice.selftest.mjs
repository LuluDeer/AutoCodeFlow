/**
 * C5（Wave 32）会话面**重试可见** selftest（裸 Node：纯函数逐值 + 静态护栏）。
 *
 * 运行：node src/renderer/employee/session-step-notice.selftest.mjs
 *
 * 缺口：服务端把「试了几次 / 哪一类失败 / 几秒后自动再试」写进了失败步骤正文
 * （`[模型调用失败·attempt=3/3·kind=rate_limit] 原文`、
 *  `[自动续跑] 60s 后第 1 次重试（上次：rate_limit）`），桌面此前把这行当普通
 * assistant 说话渲染 ⇒ 三条信息全在字面里却读不出来。
 *
 * 覆盖：
 *  ① 形状逐字（与服务端 `agent-llm-retry-notice.spec.ts` 用**同一组字面量**）；
 *  ② 受控词表 9 类逐类解析 + 人话映射（zh 全量、en 抽样）；
 *  ③ 畸形矩阵一律 null（旧格式 / 缺分隔空格 / 中间出现 / attempt 越界 / 空值）；
 *  ④ 词表漂移：未知令牌仍可解析但 `kindRecognized=false`，人话落「原因未知」；
 *  ⑤ 自动续跑：秒数/次数/上次错因逐字段，且正文为空（不渲染空气泡）；
 *  ⑥ 剥前缀只发生在命中时（未命中的自由文本原样返回）；
 *  ⑦ 静态护栏：受控前缀字面量只出现在唯一解析模块；会话面用解析器 + `data-step-notice`。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-step-notice selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

/** 文案模块按语言各加载一份（与 texts.ts 的 resolveRendererLocale 口径一致）。 */
function textsFor(locale) {
  return loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale },
  });
}

const textsZh = textsFor('zh');
const textsEn = textsFor('en');

const noticeZh = loadTsModule(resolve(here, 'session-step-notice.ts'), {
  './texts': textsZh,
});
const noticeEn = loadTsModule(resolve(here, 'session-step-notice.ts'), {
  './texts': textsEn,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/* --------------------- ① 形状逐字（N-04 与证据护栏一致） --------------------- */

test('① 与服务端同一组字面量：失败前缀逐字可解析', () => {
  const parsed = noticeZh.parseLlmFailureNotice(
    '[模型调用失败·attempt=3/3·kind=rate_limit] 429 rate limit exceeded',
  );
  assert.notEqual(parsed, null);
  assert.equal(parsed.attempt, 3);
  assert.equal(parsed.maxAttempts, 3);
  assert.equal(parsed.kind, 'rate_limit');
  assert.equal(parsed.detail, '429 rate limit exceeded');
  assert.equal(parsed.kindRecognized, true);
});

test('① 自动续跑前缀逐字可解析', () => {
  const parsed = noticeZh.parseAutoResumeNotice(
    '[自动续跑] 60s 后第 1 次重试（上次：rate_limit）',
  );
  assert.notEqual(parsed, null);
  assert.equal(parsed.delaySeconds, 60);
  assert.equal(parsed.retryNumber, 1);
  assert.equal(parsed.previousKind, 'rate_limit');
  assert.equal(parsed.detail, '');
});

test('① 前缀常量与服务端字面量同源', () => {
  assert.equal(noticeZh.LLM_FAILURE_STEP_HEAD, '[模型调用失败');
  assert.equal(noticeZh.AUTO_RESUME_STEP_HEAD, '[自动续跑] ');
});

/* --------------------------- ② 词表逐类 + 人话 ---------------------------- */

test('② 受控词表 9 类与服务端逐项一致', () => {
  assert.deepEqual(
    [...noticeZh.CLIENT_LLM_FAILURE_KINDS],
    [
      'rate_limit',
      'timeout',
      'auth',
      'context_length',
      'bad_request',
      'server',
      'network',
      'canceled',
      'unknown',
    ],
  );
});

test('② 每一类都解析得出，且 zh 人话互不相同', () => {
  const labels = [];
  for (const kind of noticeZh.CLIENT_LLM_FAILURE_KINDS) {
    const parsed = noticeZh.parseSessionStepNotice(
      `[模型调用失败·attempt=2/3·kind=${kind}] 原文`,
    );
    assert.equal(parsed.type, 'llm_failure');
    assert.equal(parsed.kind, kind);
    labels.push(textsZh.tRetryKind(kind));
  }
  // unknown 与其余 8 类必须都不同（否则分类在界面上等于没分类）。
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(textsZh.tRetryKind('unknown'), '原因未知');
});

test('② en 抽样人话 + 全量词表都有键', () => {
  assert.equal(textsEn.tRetryKind('rate_limit'), 'rate limited');
  assert.equal(textsEn.tRetryKind('auth'), 'authentication failed');
  assert.equal(textsEn.tRetryKind('unknown'), 'unknown reason');
  for (const kind of noticeEn.CLIENT_LLM_FAILURE_KINDS) {
    assert.equal(typeof textsEn.tRetryKind(kind), 'string');
    assert.notEqual(textsEn.tRetryKind(kind), '');
  }
});

/* ------------------------- ③ 畸形矩阵一律 null --------------------------- */

test('③ 旧格式与自由文本一律 null（绝不「尽力猜」）', () => {
  const cases = [
    '[模型调用失败] 401 invalid api key', // 旧格式（历史行）
    '[模型调用失败·attempt=3/3·kind=auth]no-space',
    '用户说：[模型调用失败·kind=auth] x',
    '[模型调用失败·attempt=3/3·kind=auth x',
    '[模型调用成功·kind=auth] x',
    '模型调用失败，请重试',
    '[自动续跑] 60s 后第 1 次重试',
    '系统会在 60 秒后自动续跑',
    '[自动续跑] 60s 后第 1 次重试（上次：auth',
    '',
    null,
    undefined,
    42,
  ];
  for (const content of cases) {
    assert.equal(
      noticeZh.parseSessionStepNotice(content),
      null,
      `不应解析：${JSON.stringify(content)}`,
    );
  }
});

test('③ attempt 越界/自相矛盾的形态一律 null（不渲染像事实的假数字）', () => {
  for (const content of [
    '[模型调用失败·attempt=0/3·kind=auth] x',
    '[模型调用失败·attempt=4/3·kind=auth] x',
    '[模型调用失败·attempt=1000/1000·kind=auth] x',
    '[模型调用失败·attempt=3·kind=auth] x',
  ]) {
    assert.equal(noticeZh.parseLlmFailureNotice(content), null, content);
  }
});

test('③ 超长正文照常解析，detail 不截断', () => {
  const long = 'x'.repeat(10_000);
  const parsed = noticeZh.parseSessionStepNotice(
    `[模型调用失败·attempt=3/3·kind=server] ${long}`,
  );
  assert.equal(parsed.detail.length, 10_000);
});

test('③ 少数的「合理缺省」仍可解析：attempt 缺席（流式路径）', () => {
  const parsed = noticeZh.parseSessionStepNotice('[模型调用失败·kind=auth] invalid api key');
  assert.notEqual(parsed, null);
  assert.equal(parsed.attempt, null);
  assert.equal(parsed.maxAttempts, null);
  assert.equal(parsed.kind, 'auth');
});

/* --------------------------- ④ 词表漂移可见 ------------------------------ */

test('④ 词表外令牌仍可解析，但标记未识别并保留原令牌', () => {
  const parsed = noticeZh.parseLlmFailureNotice(
    '[模型调用失败·attempt=2/3·kind=quota_exhausted] 配额没了',
  );
  assert.equal(parsed.kind, 'unknown');
  assert.equal(parsed.rawKind, 'quota_exhausted');
  assert.equal(parsed.kindRecognized, false);
});

test('④ 未识别令牌的人话落「原因未知」（不把内部令牌直接显示给员工）', () => {
  const view = noticeZh.stepNoticeView({
    type: 'llm_failure',
    ...noticeZh.parseLlmFailureNotice(
      '[模型调用失败·attempt=2/3·kind=quota_exhausted] 配额没了',
    ),
  });
  assert.equal(view.tone, 'danger');
  assert.equal(view.badge, textsZh.tEmployee('employee.retry.failure'));
  assert.ok(view.subtitle.includes('第 2/3 次尝试后放弃'), view.subtitle);
  assert.ok(view.subtitle.includes('未知'), view.subtitle);
  assert.ok(!view.subtitle.includes('quota_exhausted'), '内部令牌不得出现在界面上');
});

/* --------------------------- ⑤ 自动续跑人话 ------------------------------ */

test('⑤ 自动续跑渲染：徽标 + 「N 秒后第 k 次（上次：限流）」+ 空正文', () => {
  const notice = noticeZh.parseSessionStepNotice(
    '[自动续跑] 60s 后第 1 次重试（上次：rate_limit）',
  );
  const view = noticeZh.stepNoticeView(notice);
  assert.equal(view.tone, 'warning');
  assert.equal(view.badge, '即将自动重试');
  assert.ok(view.subtitle.includes('60 秒后第 1 次重试'), view.subtitle);
  assert.ok(view.subtitle.includes('限流'), view.subtitle);
  assert.equal(view.body, '', '续跑行本身没有别的信息，不该渲染空气泡');
  assert.equal(textsEn.tEmployee('employee.retry.autoResume'), 'Retrying automatically soon');
});

test('⑤ 次数未知时明说「未知」，不编 1/1', () => {
  const view = noticeZh.stepNoticeView(
    noticeZh.parseSessionStepNotice('[模型调用失败·kind=timeout] ETIMEDOUT'),
  );
  assert.equal(
    view.subtitle,
    `${textsZh.tEmployee('employee.retry.attemptUnknown')} · ${textsZh.tRetryKind('timeout')}`,
  );
});

test('⑤ 多次续跑的次数来自报文（第 2 次也能读对）', () => {
  const notice = noticeZh.parseSessionStepNotice(
    '[自动续跑] 60s 后第 2 次重试（上次：server）',
  );
  assert.equal(notice.retryNumber, 2);
  const view = noticeZh.stepNoticeView(notice);
  assert.ok(view.subtitle.includes('第 2 次重试'), view.subtitle);
  assert.ok(view.subtitle.includes(textsZh.tRetryKind('server')), view.subtitle);
});

/* ------------------------------ ⑥ 剥前缀 -------------------------------- */

test('⑥ 命中时剥掉前缀（正文只留原文），未命中时原样返回', () => {
  const notice = noticeZh.parseSessionStepNotice(
    '[模型调用失败·attempt=3/3·kind=server] bad gateway',
  );
  assert.equal(noticeZh.stepNoticeBody('[模型调用失败·attempt=3/3·kind=server] bad gateway', notice), 'bad gateway');
  assert.equal(noticeZh.stepNoticeBody('普通一句话', null), '普通一句话');
  assert.equal(noticeZh.stepNoticeBody('', null), '');
});

/* ----------------------------- ⑦ 静态护栏 ------------------------------- */

test('⑦ 受控前缀字面量只出现在唯一解析模块（渲染层不得各写一份）', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) {
        walk(p);
        continue;
      }
      if (!p.endsWith('.ts') && !p.endsWith('.tsx')) continue;
      if (p.endsWith('session-step-notice.ts')) continue;
      const src = readFileSync(p, 'utf8');
      if (src.includes('[模型调用失败') || src.includes('[自动续跑] ')) {
        offenders.push(p.replace(here, 'employee'));
      }
    }
  };
  walk(resolve(here, '..'));
  assert.deepEqual(offenders, [], `这些文件自己写了前缀字面量：${offenders.join(', ')}`);
});

test('⑦ 会话面用解析器 + data 标记，且没有宽松的 includes 判前缀', () => {
  const parts = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  assert.ok(parts.includes("import { parseSessionStepNotice, stepNoticeView } from './session-step-notice'"));
  assert.ok(parts.includes('data-step-notice={notice?.type}'));
  // 宽松匹配会把「唯一事实源」复制到渲染层：明确禁止。
  assert.ok(!parts.includes('.includes(LLM_FAILURE_STEP_HEAD'));
  assert.ok(!parts.includes('startsWith(LLM_FAILURE_STEP_HEAD'));
  const moduleSrc = readFileSync(resolve(here, 'session-step-notice.ts'), 'utf8');
  // 两个正则都必须整串锚定（`^…$`）。判据取自**源码里的字面量**：模板串以 `^`
  // 开头、以 `$` 收尾 —— 这两条任一被改掉，'尽力猜' 就会悄悄回到渲染层。
  const literals = moduleSrc.match(/new RegExp\([\s\S]*?`[^`]*`/g) ?? [];
  assert.ok(literals.length >= 2, '应能从源码里定位两个 RegExp 字面量');
  for (const literal of literals) {
    const body = literal.slice(literal.lastIndexOf('`') === -1 ? 0 : literal.indexOf('`'));
    assert.ok(/^`\^/.test(body), `正则必须锚定行首：${body.slice(0, 40)}`);
    assert.ok(body.includes('$`'), `正则必须锚定行尾：${body.slice(-20)}`);
  }
});

test('⑦ 文案 zh/en 成对：新增键两边都在', () => {
  const keys = Object.keys(textsZh.EMPLOYEE_TEXTS.zh);
  const enKeys = Object.keys(textsEn.EMPLOYEE_TEXTS.en);
  assert.deepEqual([...keys].sort(), [...enKeys].sort());
  for (const key of [
    'employee.retry.failure',
    'employee.retry.attempt',
    'employee.retry.attemptUnknown',
    'employee.retry.autoResume',
    'employee.retry.autoResumeDetail',
    'employee.retry.kind.unknown',
  ]) {
    assert.ok(keys.includes(key), `zh 缺键 ${key}`);
    assert.ok(enKeys.includes(key), `en 缺键 ${key}`);
  }
});

assert.ok(passed >= 15, `用例数偏少：${passed}`);
console.log(`session-step-notice selftest: ${passed} passed`);
