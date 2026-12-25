/**
 * C14 已保存产物「在本机定位」自检（node 直接运行，无 React / 无 Electron）。
 *
 * 覆盖：
 *  ① 主进程内存白名单（employee-artifact-reveal-pure.ts）逐值反证：命中/未保存/
 *    伪造路径/其它会话/其它文件名/非法 UUID/坏文件名/相对路径一律拒绝；
 *    上限 FIFO、重复保存刷新路径、clear；
 *  ② 渲染层桥封装（artifact-actions.ts）：包络归一、缺桥、桥异常、入参只送
 *    标识（**不传路径**）；
 *  ③ 静态护栏：渲染层源文件不出现 filePath；SessionPaneParts 只在保存成功时
 *    给「在本机定位」按钮；主进程只在 rename 成功之后 remember、且只在查白名单
 *    命中后才 shell.showItemInFolder；
 *  ④ 文案 zh/en 键位一致。
 *
 * 运行：node src/renderer/employee/artifact-reveal.selftest.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const mainDir = resolve(here, '../../main/acf-console');

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`artifact-reveal selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const mainPure = loadTsModule(resolve(mainDir, 'employee-artifact-pure.ts'), {
  'node:path': path,
});
const revealPure = loadTsModule(resolve(mainDir, 'employee-artifact-reveal-pure.ts'), {
  'node:path': path,
  './employee-artifact-pure': mainPure,
});
const revealTexts = loadTsModule(resolve(here, 'artifact-reveal-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const artifactTexts = loadTsModule(resolve(here, 'artifact-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
// 桥模块只依赖 artifact-texts：C14 的展示文案在 artifact-reveal-texts.ts，
// 两者只共享类型（import type 在 transpile 后擦除，不会变成运行时依赖）。
const actions = loadTsModule(resolve(here, 'artifact-actions.ts'), {
  './artifact-texts': artifactTexts,
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
/** 去掉块注释与整行 // 注释：静态护栏只看代码，不吃文档里的“禁止 filePath”字样。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}
/** 去标签只留可见文本：核对「提示里没有路径」要看文本，闭合标签本身就带 '/'。 */
function visibleText(html) {
  return html.replace(/<[^>]*>/g, '');
}
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const EXEC = '11111111-2222-4333-8444-555555555555';
const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SAVED_PATH = '/Users/somebody/Downloads/report.txt';

function entry(over = {}) {
  return { sessionId: SESSION, executionId: EXEC, name: 'report.txt', filePath: SAVED_PATH, ...over };
}
function input(over = {}) {
  return { sessionId: SESSION, executionId: EXEC, name: 'report.txt', ...over };
}

await test('白名单命中：同一标识组合才能查到主进程记录的绝对路径', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  check(registry.remember(entry()) === true, '合法绝对路径应可登记');
  const hit = registry.lookup(input());
  check(hit.ok === true, '同组合应命中');
  check(hit.ok === true && hit.filePath === SAVED_PATH, '命中应返回本次保存的路径');
  check(registry.size() === 1, '白名单应有 1 条');
});

await test('反证：未保存 / 其它会话 / 其它文件名 / 其它执行 一律 not_saved', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  registry.remember(entry());
  const otherExec = registry.lookup(input({ executionId: '99999999-8888-4777-8666-555555555555' }));
  check(otherExec.ok === false && otherExec.code === 'not_saved', '其它执行 ID 必须拒绝');
  const otherSession = registry.lookup(
    input({ sessionId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' }),
  );
  check(otherSession.ok === false && otherSession.code === 'not_saved', '其它会话必须拒绝');
  const noSession = registry.lookup({ executionId: EXEC, name: 'report.txt' });
  check(noSession.ok === false && noSession.code === 'not_saved', '缺 sessionId 是不同组合，必须拒绝');
  const otherName = registry.lookup(input({ name: 'other.txt' }));
  check(otherName.ok === false && otherName.code === 'not_saved', '其它文件名必须拒绝');
  check(typeof otherName.error === 'string' && otherName.error.length > 0, '拒绝必须带人话');
});

await test('反证：伪造路径（入参自带 filePath / path）不得绕过白名单', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  registry.remember(entry());
  const forged = registry.lookup(input({ filePath: '/etc/passwd' }));
  check(forged.ok === true, '标识命中时按白名单返回（不因为多塞字段就改行为）');
  check(forged.ok === true && forged.filePath === SAVED_PATH, '返回的必须是登记过的路径');
  const wrongComboForged = registry.lookup(
    input({ executionId: '99999999-8888-4777-8666-555555555555', filePath: '/etc/passwd' }),
  );
  check(wrongComboForged.ok === false && wrongComboForged.code === 'not_saved', '组合不符+伪造路径必须拒绝');
  const emptyRegistry = revealPure.createSavedArtifactRegistry();
  const forgedEmpty = emptyRegistry.lookup(input({ filePath: '/etc/passwd' }));
  check(forgedEmpty.ok === false && forgedEmpty.code === 'not_saved', '空白名单必须拒绝');
});

await test('反证：非法入参形态一律 not_saved（空 / 字符串 / 数组 / 坏 UUID / 坏文件名）', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  registry.remember(entry());
  for (const bad of [null, undefined, 'report.txt', 42, [], { executionId: EXEC }]) {
    const out = registry.lookup(bad);
    check(out.ok === false && out.code === 'not_saved', `非法入参 ${JSON.stringify(bad)} 必须拒绝`);
  }
  const badUuid = registry.lookup(input({ executionId: 'not-a-uuid' }));
  check(badUuid.ok === false, '非 UUID 执行 ID 必须拒绝');
  const badName = registry.lookup(input({ name: '../etc/passwd' }));
  check(badName.ok === false, '路径穿越文件名必须拒绝');
});

await test('登记侧：相对路径 / 空路径 / 非法标识不予登记', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  check(registry.remember(entry({ filePath: 'relative/report.txt' })) === false, '相对路径不得登记');
  check(registry.remember(entry({ filePath: '' })) === false, '空路径不得登记');
  check(registry.remember(entry({ filePath: '~/report.txt' })) === false, '~ 家目录缩写不是绝对路径');
  check(registry.remember(entry({ executionId: 'x' })) === false, '非法执行 ID 不得登记');
  check(registry.remember(null) === false, '空 entry 不得登记');
  check(registry.size() === 0, '以上都应被拒，白名单仍为空');
  check(registry.lookup(input()).ok === false, '没登记过就查不到');
});

await test('上限与 FIFO：超出上限淘汰最旧，重复保存刷新路径并移到队尾', () => {
  const registry = revealPure.createSavedArtifactRegistry(3);
  const execA = '11111111-2222-4333-8444-555555555551';
  const execB = '11111111-2222-4333-8444-555555555552';
  const execC = '11111111-2222-4333-8444-555555555553';
  const execD = '11111111-2222-4333-8444-555555555554';
  check(registry.remember(entry({ executionId: execA, filePath: '/tmp/a.txt' })), 'A');
  check(registry.remember(entry({ executionId: execB, filePath: '/tmp/b.txt' })), 'B');
  check(registry.remember(entry({ executionId: execC, filePath: '/tmp/c.txt' })), 'C');
  check(registry.size() === 3, '上限 3');
  check(registry.remember(entry({ executionId: execD, filePath: '/tmp/d.txt' })), 'D');
  check(registry.size() === 3, '超限后仍为 3（FIFO 淘汰）');
  check(registry.lookup(input({ executionId: execA })).ok === false, '最旧的 A 应被淘汰');
  check(registry.lookup(input({ executionId: execD })).ok === true, '最新的 D 应命中');

  const registry2 = revealPure.createSavedArtifactRegistry(2);
  check(registry2.remember(entry({ executionId: execA, filePath: '/tmp/a1.txt' })), 'A1');
  check(registry2.remember(entry({ executionId: execB, filePath: '/tmp/b1.txt' })), 'B1');
  check(registry2.remember(entry({ executionId: execA, filePath: '/tmp/a2.txt' })), 'A2 刷新');
  const refreshed = registry2.lookup(input({ executionId: execA }));
  check(refreshed.ok === true && refreshed.filePath === '/tmp/a2.txt', '重存应刷新为最新路径');
  check(registry2.remember(entry({ executionId: execC, filePath: '/tmp/c1.txt' })), 'C1');
  check(registry2.lookup(input({ executionId: execA })).ok === true, '刷新后的 A 应仍在白名单');
  check(registry2.lookup(input({ executionId: execB })).ok === false, 'B 成了最旧，应被淘汰');
});

await test('clear：重启语义的替身——清空后一律 not_saved', () => {
  const registry = revealPure.createSavedArtifactRegistry();
  registry.remember(entry());
  check(registry.lookup(input()).ok === true, '清空前命中');
  registry.clear();
  check(registry.size() === 0, 'clear 后为空');
  const afterClear = registry.lookup(input());
  check(afterClear.ok === false && afterClear.code === 'not_saved', '清空后一律 not_saved（重启即预期行为）');
});

await test('savedArtifactKey：规范化后的三段组合键，非法入参 → null', () => {
  const key = revealPure.savedArtifactKey(input());
  check(typeof key === 'string' && key.split('\u0000').length === 3, '组合键应为三段');
  check(revealPure.savedArtifactKey(input({ sessionId: undefined })) !== key, '缺会话是不同键');
  check(revealPure.savedArtifactKey({ executionId: 'x', name: 'y' }) === null, '非法入参 → null');
  check(revealPure.savedArtifactKey(null) === null, 'null → null');
});

await test('渲染层归一：包络/裸 outcome/失败 code/坏形状', () => {
  const wrapped = actions.normalizeRevealOutcome({ ok: true, data: { ok: true, revealed: true } });
  check(wrapped.ok === true && wrapped.revealed === true, '应解 preload 包络');
  const bare = actions.normalizeRevealOutcome({ ok: true, revealed: true });
  check(bare.ok === true, '裸 outcome 也应接受');
  const notSaved = actions.normalizeRevealOutcome({ ok: false, code: 'not_saved', error: 'x' });
  check(notSaved.ok === false && notSaved.code === 'not_saved', 'code 应透传（文案由 UI 层本地化）');
  check(notSaved.ok === false && notSaved.error.length > 0, '诊断串不应为空');
  check(revealTexts.artifactRevealFailureText('not_saved').includes('保存'), 'not_saved 应给人话提示');
  const unknownCode = actions.normalizeRevealOutcome({ ok: false, code: 'weird_internal_error' });
  check(unknownCode.ok === false && unknownCode.code === 'unknown', '未知 code 归一为 unknown');
  check(actions.normalizeRevealOutcome({ ok: true }).ok === false, 'revealed 缺失 → bad_shape');
  check(actions.normalizeRevealOutcome('nope').ok === false, '非对象 → bad_shape');
  check(actions.normalizeRevealOutcome(null).ok === false, 'null → bad_shape');
});

await test('文案：定位成功/失败两态都有人话，且不展示绝对路径', () => {
  const okNotice = revealTexts.describeRevealOutcome({ ok: true, revealed: true });
  check(okNotice.tone === 'success' && okNotice.message.length > 0, '成功应是 success 提示');
  check(!okNotice.message.includes('/'), '成功提示不得包含路径分隔符');
  for (const code of ['not_saved', 'bridge_missing', 'ipc_failed', 'bad_shape', 'unknown']) {
    const notice = revealTexts.describeRevealOutcome({ ok: false, code, error: code });
    check(notice.tone === 'error' && notice.message.length > 0, `${code} 应有人话提示`);
    check(!notice.message.includes('/'), `${code} 提示不得包含路径`);
  }
  check(revealTexts.artifactRevealFailureText('nope').length > 0, '未知 code 应回落通用文案');
});

await test('桥：缺桥 → bridge_missing；包络成功；桥 reject → ipc_failed；入参只送标识', async () => {
  const previous = globalThis.window;
  const seen = [];
  try {
    globalThis.window = { electronAPI: { acfConsole: {} } };
    const missing = await actions.revealSavedArtifact(input());
    check(missing.ok === false && missing.code === 'bridge_missing', '缺桥应 bridge_missing');

    globalThis.window.electronAPI.acfConsole.employeeArtifactReveal = async (payload) => {
      seen.push(payload);
      return { ok: true, data: { ok: true, revealed: true } };
    };
    const ok = await actions.revealSavedArtifact(input());
    check(ok.ok === true && ok.revealed === true, '假桥应返回成功');
    check(seen.length === 1, '桥应被调用一次');
    check(
      Object.keys(seen[0]).sort().join(',') === 'executionId,name,sessionId',
      `入参应只含标识三段，实际 ${Object.keys(seen[0]).join(',')}`,
    );
    check(seen[0].filePath === undefined, '入参不得包含 filePath');

    await actions.revealSavedArtifact({ ...input(), filePath: '/etc/passwd', path: '/etc/passwd' });
    check(seen.length === 2, '第二次调用');
    check(seen[1].filePath === undefined && seen[1].path === undefined, '多塞的路径不得传下去');

    globalThis.window.electronAPI.acfConsole.employeeArtifactReveal = async () => {
      throw new Error('boom at /Users/secret/path');
    };
    const thrown = await actions.revealSavedArtifact(input());
    check(thrown.ok === false && thrown.code === 'ipc_failed', '桥 reject 应 ipc_failed');
    check(!thrown.error.includes('boom') && !thrown.error.includes('/Users'), '不得透出原始异常/路径');

    globalThis.window.electronAPI.acfConsole.employeeArtifactReveal = async () => ({
      ok: false,
      error: 'ipc layer failure',
    });
    const failed = await actions.revealSavedArtifact(input());
    check(failed.ok === false && failed.code === 'unknown', '失败包络应归一为 unknown');
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

await test('静态护栏：渲染层不传路径，SessionPaneParts 仅在保存成功时给定位按钮', () => {
  const actionsSrc = stripComments(readFileSync(resolve(here, 'artifact-actions.ts'), 'utf8'));
  check(!actionsSrc.includes('filePath'), '渲染层源文件不得出现 filePath 字段（零穿越面）');
  check(!actionsSrc.includes('absolutePath'), '渲染层不得出现 absolutePath');
  check(actionsSrc.includes('employeeArtifactReveal'), '桥名应为 employeeArtifactReveal');
  check(actionsSrc.includes('export async function revealSavedArtifact'), '应有 revealSavedArtifact 导出');

  const parts = stripComments(readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8'));
  check(parts.includes('revealSavedArtifact('), 'SessionArtifactsSection 应调用定位桥');
  check(parts.includes("tArtifactReveal('artifact.reveal.action')"), '应有「在本机定位」按钮文案');
  check(parts.includes("saveNotice.tone === 'success'"), '定位按钮只在保存成功时出现');
  check(!parts.includes('filePath'), 'SessionPaneParts 不得涉及文件路径');
  check(!parts.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');
});

await test('静态护栏：主进程只对白名单命中调 shell.showItemInFolder，登记在 rename 之后', () => {
  const ipc = readFileSync(resolve(mainDir, 'employee-artifact-ipc.ts'), 'utf8');
  check(
    ipc.includes("reveal: 'acfConsole:employeeArtifactReveal'"),
    'channel 字面量必须是 acfConsole:employeeArtifactReveal',
  );
  check(ipc.includes('shell.showItemInFolder'), '命中后应走 shell.showItemInFolder');
  check(ipc.includes('revealSavedEmployeeArtifact'), '应导出 revealSavedEmployeeArtifact');
  check(ipc.includes('savedArtifacts.lookup(input)'), '必须先查内存白名单');
  check(!ipc.includes('input.filePath'), '不得从入参读 filePath');
  const renameAt = ipc.indexOf('await rename(tempPath, target.path)');
  const rememberAt = ipc.indexOf('savedArtifacts.remember(');
  check(renameAt > 0 && rememberAt > renameAt, '登记必须发生在最终 rename 成功之后');
  check(
    (ipc.match(/savedArtifacts\.lookup/g) || []).length === 1,
    '读白名单只应出现在 reveal 编排里（save 不查、别处不查）',
  );

  const pure = readFileSync(resolve(mainDir, 'employee-artifact-reveal-pure.ts'), 'utf8');
  check(!/from ['"]electron['"]/.test(pure), '纯白名单层不得 import electron');
  check(!/from ['"]node:fs/.test(pure), '纯白名单层不得碰 fs');
});

await test('文案：C14 键位 zh/en 严格一致', () => {
  const zh = Object.keys(revealTexts.ARTIFACT_REVEAL_TEXTS.zh).sort();
  const en = Object.keys(revealTexts.ARTIFACT_REVEAL_TEXTS.en).sort();
  check(zh.length === en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) check(en.includes(key), `en 缺少键 ${key}`);
  check(revealTexts.tArtifactReveal('artifact.reveal.action').length > 0, '按钮文案不应为空');
});

// ── 渲染层（内存替身，无 Electron / 无浏览器）────────────────────────────────
// 预览对话框保存成功后要出「在本机定位」：react-dom/server 核对按钮的出现条件与
// 提示结构，并按捕获到的 onClick 真调一次压缩后的桥（入参只许三段标识）。
const React = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

function loadTsxModule(file, deps) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`artifact-reveal selftest(render): ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

/** 每次渲染时捕获 Button 的全部 props，便于按 data-testid 找到按钮并真调 onClick。 */
const renderedButtons = [];
const reactStub = {
  __esModule: true,
  default: React.default ?? React,
  useState: React.useState,
  useEffect: React.useEffect,
  useCallback: React.useCallback,
  useRef: React.useRef,
  createElement: React.createElement,
  Fragment: React.Fragment,
};
const lucideStub = new Proxy(
  {},
  { get: (_target, name) => () => React.createElement('svg', { 'data-icon': String(name) }) },
);
const uiStub = {
  Button: (props) => {
    renderedButtons.push(props);
    return React.createElement(
      'button',
      {
        type: props.type,
        disabled: props.disabled,
        title: props.title,
        'data-testid': props['data-testid'],
        onClick: props.onClick,
      },
      props.children,
    );
  },
  Dialog: (props) => (props.open ? React.createElement('div', null, props.children) : null),
  DialogContent: (props) => React.createElement('div', null, props.children),
  DialogHeader: (props) => React.createElement('div', null, props.children),
  DialogTitle: (props) => React.createElement('h2', null, props.children),
  DialogDescription: (props) => React.createElement('p', null, props.children),
};
const preview = loadTsxModule(resolve(here, 'artifact-preview.tsx'), {
  react: reactStub,
  'lucide-react': lucideStub,
  '../ui': uiStub,
  './model': { formatArtifactSize: (bytes) => `${bytes} B` },
  './artifact-texts': artifactTexts,
  './artifact-actions': actions,
  './artifact-reveal-texts': revealTexts,
});

const REVEAL_LABEL = revealTexts.tArtifactReveal('artifact.reveal.action');
const PREVIEW_ARTIFACT = {
  id: 'artifact-1',
  name: 'report.txt',
  contentType: 'text/plain',
  sizeBytes: 5,
  executionId: EXEC,
};

function renderPreviewDialog(over = {}) {
  renderedButtons.length = 0;
  return renderToStaticMarkup(
    React.createElement(preview.ArtifactPreviewDialog, {
      sessionId: SESSION,
      artifact: PREVIEW_ARTIFACT,
      open: true,
      onOpenChange: () => {},
      onSave: () => {},
      saving: false,
      saveEnabled: true,
      saveDisabledReason: null,
      saveNotice: null,
      ...over,
    }),
  );
}

await test('渲染（内存替身）：预览对话框保存成功后给「在本机定位」，点击只送标识调 reveal', async () => {
  const previousWindow = globalThis.window;
  const calls = [];
  try {
    globalThis.window = {
      electronAPI: {
        acfConsole: {
          employeeArtifactReveal: async (payload) => {
            calls.push(payload);
            return { ok: true, data: { ok: true, revealed: true } };
          },
        },
      },
    };
    const html = renderPreviewDialog({
      saveNotice: { tone: 'success', message: '已保存 report.txt', artifactId: PREVIEW_ARTIFACT.id },
    });
    check(html.includes('data-testid="artifact-preview-reveal"'), '保存成功后应渲染定位按钮');
    check(html.includes(REVEAL_LABEL), '按钮应复用「在本机定位」文案');
    check(!html.includes(SAVED_PATH) && !html.includes('/Users'), '对话框不得展示绝对路径');

    const revealButton = renderedButtons.find((p) => p['data-testid'] === 'artifact-preview-reveal');
    check(revealButton !== undefined, '应能捕获定位按钮');
    check(revealButton.disabled === false, '空闲时定位按钮应可点');

    revealButton.onClick();
    await new Promise((done) => setTimeout(done, 0));
    check(calls.length === 1, `点击应调用一次 reveal，实际 ${calls.length}`);
    check(
      Object.keys(calls[0]).sort().join(',') === 'executionId,name,sessionId',
      `reveal 入参只应是三段标识，实际 ${Object.keys(calls[0]).join(',')}`,
    );
    check(
      calls[0].sessionId === SESSION && calls[0].executionId === EXEC && calls[0].name === 'report.txt',
      '应定位当前预览的这个产物',
    );
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

await test('渲染（内存替身）：保存取消/失败、无提示、别的产物提示都不给定位按钮', () => {
  const cases = [
    ['取消保存', { tone: 'neutral', message: '已取消保存（artifact.save.cancelled）' }],
    ['保存失败', { tone: 'error', message: '保存失败，请稍后重试' }],
    ['没有保存提示', null],
    ['提示属于别的产物', { tone: 'success', message: '已保存 other.txt', artifactId: 'artifact-2' }],
  ];
  for (const [label, saveNotice] of cases) {
    const html = renderPreviewDialog({ saveNotice });
    check(!html.includes('data-testid="artifact-preview-reveal"'), `${label} 不应渲染定位按钮`);
    check(
      renderedButtons.every((p) => p['data-testid'] !== 'artifact-preview-reveal'),
      `${label} 不应创建定位按钮`,
    );
  }

  // 父级已按 artifactId 过滤；提示没带 artifactId 时按「属于当前产物」处理。
  const noId = renderPreviewDialog({ saveNotice: { tone: 'success', message: '已保存 report.txt' } });
  check(noId.includes('data-testid="artifact-preview-reveal"'), '缺 artifactId 的成功提示仍应给定位按钮');
  check(noId.includes(artifactTexts.tArtifact('artifact.action.save')), '保存按钮应保留');
  check(noId.includes(artifactTexts.tArtifact('artifact.preview.close')), '关闭按钮应保留');
});

await test('渲染（内存替身）：定位短提示成功/失败两态可读，请求中按钮禁用', () => {
  const failedHtml = renderToStaticMarkup(
    React.createElement(preview.ArtifactPreviewReveal, {
      busy: false,
      notice: revealTexts.describeRevealOutcome({ ok: false, code: 'not_saved', error: 'not_saved' }),
      onReveal: () => {},
    }),
  );
  check(failedHtml.includes('role="alert"'), '失败提示应是 alert');
  check(failedHtml.includes(revealTexts.artifactRevealFailureText('not_saved')), '失败提示应是人话');
  check(!visibleText(failedHtml).includes('/'), '失败提示文本不得出现路径分隔符');
  check(failedHtml.includes('data-testid="artifact-preview-reveal"'), '失败后按钮仍在（可重试）');

  const doneHtml = renderToStaticMarkup(
    React.createElement(preview.ArtifactPreviewReveal, {
      busy: false,
      notice: revealTexts.describeRevealOutcome({ ok: true, revealed: true }),
      onReveal: () => {},
    }),
  );
  check(doneHtml.includes('role="status"'), '成功提示应是 status');
  check(!visibleText(doneHtml).includes('/'), '成功提示文本不得出现路径分隔符');

  const busyHtml = renderToStaticMarkup(
    React.createElement(preview.ArtifactPreviewReveal, { busy: true, notice: null, onReveal: () => {} }),
  );
  check(busyHtml.includes('disabled'), '请求中按钮应禁用（防重复点击）');
  const idleHtml = renderToStaticMarkup(
    React.createElement(preview.ArtifactPreviewReveal, { busy: false, notice: null, onReveal: () => {} }),
  );
  check(!idleHtml.includes('disabled'), '空闲时按钮不应禁用');
});

await test('静态护栏：预览对话框复用 reveal 桥与文案，且不碰路径', () => {
  const dialog = stripComments(readFileSync(resolve(here, 'artifact-preview.tsx'), 'utf8'));
  check(dialog.includes('revealSavedArtifact('), '对话框应调用定位桥');
  check(dialog.includes('describeRevealOutcome('), '对话框应复用定位结果文案');
  check(dialog.includes("tArtifactReveal('artifact.reveal.action')"), '应复用「在本机定位」文案');
  check(dialog.includes("saveNotice?.tone === 'success'"), '定位按钮只在保存成功时出现');
  check(dialog.includes('revealing'), '应有请求中防重复标记');
  check(!dialog.includes('filePath'), '对话框不得涉及文件路径');
  check(!dialog.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');
});



// ── 主进程编排（真 fs + 假 dialog/假 fetch/假 shell，无 Electron 进程）────────
// 这一段证明的是**真实 save→白名单→reveal** 的链路，不是纯函数拼出来的结论。
const { mkdtempSync, rmSync, existsSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const fsPromises = await import('node:fs/promises');
const nodeCrypto = await import('node:crypto');
const nodeOs = await import('node:os');
const shellCalls = [];
const pureModules = {
  'node:path': path,
  'node:crypto': nodeCrypto,
  'node:fs/promises': fsPromises,
  'node:os': nodeOs,
  electron: {
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    shell: { showItemInFolder: (filePath) => shellCalls.push(filePath) },
  },
  '../ipc-sender-guard': {},
  './auth': { getActiveContext: () => CTX, refreshAccessToken: async () => null },
  './client': {
    acfFetch: async () => ({ ok: false, status: 0, error: 'unused' }),
    buildAcfUrl: (baseUrl, requestPath) => `${baseUrl}${requestPath}`,
    sanitizeText: (value) => String(value),
  },
  './deps': { getAcfFetchImpl: () => globalThis.fetch },
  './employee-artifact-pure': mainPure,
  './employee-artifact-reveal-pure': revealPure,
};
const CTX = { baseUrl: 'http://admin.local', accessToken: 'access-1' };
const ipc = loadTsModule(resolve(mainDir, 'employee-artifact-ipc.ts'), pureModules);

const work = mkdtempSync(path.join(tmpdir(), 'w26-reveal-selftest-'));

await test('编排：保存成功 → 登记白名单 → 按同一标识 reveal 命中同一条路径', async () => {
  const savedPath = path.join(work, 'report.txt');
  const save = await ipc.employeeArtifactSave(input(), {
    getContext: () => CTX,
    fetchImpl: async () => new Response('hello', { status: 200, headers: { 'content-length': '5' } }),
    showSaveDialog: async () => ({ canceled: false, filePath: savedPath }),
    tempRoot: () => work,
  });
  check(save.ok === true && save.status === 'saved', `保存应成功，实际 ${JSON.stringify(save)}`);
  check(existsSync(savedPath), '保存后文件应真的落在磁盘上');

  const reveal = await ipc.revealSavedEmployeeArtifact(input(), {
    showItemInFolder: (filePath) => shellCalls.push(filePath),
  });
  check(reveal.ok === true && reveal.revealed === true, '同标识 reveal 应命中');
  check(shellCalls.length === 1 && shellCalls[0] === savedPath, 'shell.showItemInFolder 应拿到保存路径');
});

await test('编排：其它会话/其它执行 reveal 一律 not_saved（白名单按完整组合）', async () => {
  const otherSession = await ipc.revealSavedEmployeeArtifact(
    { ...input(), sessionId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' },
    { showItemInFolder: (filePath) => shellCalls.push(filePath) },
  );
  check(otherSession.ok === false && otherSession.code === 'not_saved', '其它会话必须拒绝');
  const otherExec = await ipc.revealSavedEmployeeArtifact(
    { executionId: '99999999-8888-4777-8666-555555555555', name: 'report.txt' },
    { showItemInFolder: (filePath) => shellCalls.push(filePath) },
  );
  check(otherExec.ok === false && otherExec.code === 'not_saved', '没保存过的执行必须拒绝');
  const forged = await ipc.revealSavedEmployeeArtifact(
    { ...input(), filePath: '/etc/passwd' },
    { showItemInFolder: (filePath) => shellCalls.push(filePath) },
  );
  check(forged.ok === true, '组合命中时按白名单返回（路径来自白名单而非入参）');
  check(shellCalls.every((p) => p === path.join(work, 'report.txt')), '任何一次 reveal 都只能是白名单路径');
  check(shellCalls.every((p) => p !== '/etc/passwd'), '伪造路径绝不可被 reveal');
});

await test('编排：取消保存不登记（白名单只在 rename 成功之后写入）', async () => {
  const canceledInput = { ...input(), executionId: '33333333-4444-4555-8666-777777777777' };
  const canceled = await ipc.employeeArtifactSave(canceledInput, {
    getContext: () => CTX,
    fetchImpl: async () => new Response('hi', { status: 200, headers: { 'content-length': '2' } }),
    showSaveDialog: async () => ({ canceled: true }),
    tempRoot: () => work,
  });
  check(canceled.ok === true && canceled.status === 'cancelled', '取消应是正常结果');
  const revealCanceled = await ipc.revealSavedEmployeeArtifact(canceledInput, {
    showItemInFolder: (filePath) => shellCalls.push(filePath),
  });
  check(revealCanceled.ok === false && revealCanceled.code === 'not_saved', '取消的保存不得可定位');
});

await test('编排：注册 3 个 channel，含 acfConsole:employeeArtifactReveal 字面量', () => {
  const channels = [];
  ipc.registerEmployeeArtifactIpcHandlers({ handle: (channel) => channels.push(channel) });
  check(channels.length === 3, `应注册 3 个 channel，实际 ${channels.length}`);
  check(
    channels.includes('acfConsole:employeeArtifactReveal'),
    '必须注册 reveal channel 字面量 acfConsole:employeeArtifactReveal',
  );
  check(channels.includes('acfConsole:employeeArtifactSave'), 'save channel 仍在');
  check(channels.includes('acfConsole:employeeArtifactPreview'), 'preview channel 仍在');
  check(
    !channels.some((channel) => /^acfConsole:call$/.test(channel)),
    '不得出现通用转发 channel',
  );
});

rmSync(work, { recursive: true, force: true });

console.log(`\nartifact-reveal.selftest: ${passed} passed`);
