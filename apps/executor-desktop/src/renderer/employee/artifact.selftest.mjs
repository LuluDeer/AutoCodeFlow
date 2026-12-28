/**
 * C2 员工会话产物动作渲染层自检（node 直接运行，无 React / 无 Electron）。
 *
 * 覆盖：① artifact-texts 的 zh/en 键位一致；② artifact-actions 纯函数
 * （可用性判断 / 结果文案 / IPC 响应归一 / 文本截断）；③ 桥调用：缺桥
 * 返回 bridge_missing、假 window 下能 unwrap preload 包络；④ 组件护栏
 * （SessionPaneParts 真的挂了预览/保存按钮与对话框，无 innerHTML）。
 * 不跑 tsc/vite：TypeScript transpileModule 逐文件求值（同 employee.selftest.mjs）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`artifact selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const texts = loadTsModule(resolve(here, 'artifact-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const actions = loadTsModule(resolve(here, 'artifact-actions.ts'), {
  './artifact-texts': texts,
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function makeArtifact(over = {}) {
  return {
    id: 'a1',
    executionId: '11111111-2222-4333-8444-555555555555',
    name: 'report.txt',
    sizeBytes: 1200,
    contentType: 'text/plain',
    createdAt: null,
    downloadUrl: '',
    ...over,
  };
}

await test('zh/en 文案键位严格一致，tArtifact 可取值', () => {
  const zh = Object.keys(texts.ARTIFACT_TEXTS.zh).sort();
  const en = Object.keys(texts.ARTIFACT_TEXTS.en).sort();
  check(zh.length === en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) check(en.includes(key), `en 缺少键 ${key}`);
  check(texts.tArtifact('artifact.action.preview') === '预览', 'zh 预览文案不对');
  check(texts.tArtifact('artifact.action.save').length > 0, '保存文案为空');
});

await test('isPreviewableContentType：text/* 与 json/xml 才可预览', () => {
  check(actions.isPreviewableContentType('text/plain') === true, 'text/plain');
  check(actions.isPreviewableContentType('text/csv; charset=utf-8') === true, 'text/csv 带参数');
  check(actions.isPreviewableContentType('application/json') === true, 'json');
  check(actions.isPreviewableContentType('application/xml') === true, 'xml');
  check(actions.isPreviewableContentType('image/png') === false, 'png 不应可预览');
  check(actions.isPreviewableContentType('application/octet-stream') === false, 'octet 不应可预览');
  check(actions.isPreviewableContentType(null) === false, 'null 不应可预览');
});

await test('可用性：正常产物两键都可用；二进制只禁预览；超限只禁保存', () => {
  const ok = actions.artifactActionAvailability(makeArtifact());
  check(ok.preview.enabled === true && ok.save.enabled === true, '正常产物应可用');
  check(ok.preview.reason === null && ok.save.reason === null, '可用时不应有 reason');

  const bin = actions.artifactActionAvailability(makeArtifact({ contentType: 'image/png' }));
  check(bin.preview.enabled === false && typeof bin.preview.reason === 'string', '二进制应禁预览');
  check(bin.save.enabled === true, '二进制仍可保存');

  const big = actions.artifactActionAvailability(
    makeArtifact({ sizeBytes: actions.ARTIFACT_SAVE_MAX_BYTES + 1 }),
  );
  check(big.save.enabled === false && typeof big.save.reason === 'string', '超限应禁保存');
  check(big.preview.enabled === true, '超限不影响有界预览');

  const noExec = actions.artifactActionAvailability(makeArtifact({ executionId: '' }));
  check(noExec.preview.enabled === false && noExec.save.enabled === false, '缺执行 ID 两键都禁');

  const badName = actions.artifactActionAvailability(makeArtifact({ name: '../etc/passwd' }));
  check(badName.save.enabled === false && badName.preview.enabled === false, '坏文件名两键都禁');
});

await test('describeSaveOutcome：成功/取消/错误三态，错误走 code 本地化文案', () => {
  const saved = actions.describeSaveOutcome({ ok: true, status: 'saved', fileName: 'report.txt', bytes: 12 });
  check(saved.tone === 'success' && saved.message.includes('report.txt'), '成功文案应含文件名');
  const cancelled = actions.describeSaveOutcome({ ok: true, status: 'cancelled' });
  check(cancelled.tone === 'neutral' && cancelled.message.length > 0, '取消应是中性提示');
  const denied = actions.describeSaveOutcome({ ok: false, code: 'forbidden', error: 'x' });
  check(denied.tone === 'error' && denied.message.includes('无权'), '403 应是可理解文案');
  check(actions.artifactFailureText('no-such-code').length > 0, '未知 code 应回落通用文案');
});

await test('normalizePreviewOutcome：解 preload 包络 / 裸 outcome / 失败 / 坏形状', () => {
  const wrapped = actions.normalizePreviewOutcome({
    ok: true,
    data: { ok: true, text: 'hello', truncated: false, mime: 'text/plain', sizeBytes: 5 }, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  check(wrapped.ok === true && wrapped.text === 'hello' && wrapped.mime === 'text/plain', '应解包');

  const bare = actions.normalizePreviewOutcome({ ok: true, text: 'hi', truncated: true, mime: 'text/md', sizeBytes: 2 }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  check(bare.ok === true && bare.truncated === true, '裸 outcome 应通过');

  const fail = actions.normalizePreviewOutcome({ ok: true, data: { ok: false, code: 'forbidden', error: 'x' } });
  check(fail.ok === false && fail.code === 'forbidden' && fail.error.includes('无权'), '失败应本地化');

  const bad = actions.normalizePreviewOutcome({ nope: 1 });
  check(bad.ok === false && bad.code === 'bad_shape', '坏形状应 bad_shape');

  const envFail = actions.normalizePreviewOutcome({ ok: false, error: 'acf_console_failed' });
  check(envFail.ok === false && envFail.code === 'unknown', 'preload 失败包络应归一 unknown');
});

await test('normalizeSaveOutcome：saved / cancelled / 失败 / 坏形状', () => {
  const saved = actions.normalizeSaveOutcome({
    ok: true,
    data: { ok: true, status: 'saved', fileName: 'a.txt', bytes: 3 },
  });
  check(saved.ok === true && saved.status === 'saved' && saved.bytes === 3, 'saved 应解包');
  const cancelled = actions.normalizeSaveOutcome({ ok: true, data: { ok: true, status: 'cancelled' } });
  check(cancelled.ok === true && cancelled.status === 'cancelled', 'cancelled 应保留');
  const fail = actions.normalizeSaveOutcome({ ok: true, data: { ok: false, code: 'too_large', error: 'x' } });
  check(fail.ok === false && fail.code === 'too_large', 'too_large 应保留');
  check(actions.normalizeSaveOutcome(null).code === 'bad_shape', 'null 应 bad_shape');
});

await test('clipPreviewText 截断并标记（不拆代理对）', () => {
  check(actions.clipPreviewText('abc', 10).truncated === false, '短文本不应截断');
  const cut = actions.clipPreviewText('abcdef', 3);
  check(cut.text === 'abc' && cut.truncated === true, '应按上限截断');
  const emoji = actions.clipPreviewText('\u{1F600}\u{1F600}', 3);
  check(emoji.text === '\u{1F600}' && emoji.truncated === true, '不应拆代理对');
});

await test('桥缺失：无 window 时返回 bridge_missing（不抛）', async () => {
  check(typeof globalThis.window === 'undefined', '测试前 window 应未定义');
  const out = await actions.previewSessionArtifact({
    sessionId: 's',
    executionId: '11111111-2222-4333-8444-555555555555',
    name: 'report.txt',
  });
  check(out.ok === false && out.code === 'bridge_missing', '无桥应 bridge_missing');
  const save = await actions.saveSessionArtifact({
    sessionId: 's',
    executionId: '11111111-2222-4333-8444-555555555555',
    name: 'report.txt',
  });
  check(save.ok === false && save.code === 'bridge_missing', '保存无桥应 bridge_missing');
});

await test('假 window：桥调用传参并 unwrap 包络；桥 reject → ipc_failed', async () => {
  const seen = [];
  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeArtifactPreview: async (input) => {
          seen.push(input);
          return { ok: true, data: { ok: true, text: 'hello', truncated: false, mime: 'text/plain', sizeBytes: 5 } }; // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
        },
        employeeArtifactSave: async () => ({ ok: true, data: { ok: true, status: 'cancelled' } }),
      },
    },
  };
  try {
    const out = await actions.previewSessionArtifact({
      sessionId: 's',
      executionId: '11111111-2222-4333-8444-555555555555',
      name: 'report.txt',
    });
    check(out.ok === true && out.text === 'hello', '假桥应返回 text');
    check(seen.length === 1 && seen[0].name === 'report.txt', '入参应原样传给桥');
    const save = await actions.saveSessionArtifact({
      sessionId: 's',
      executionId: '11111111-2222-4333-8444-555555555555',
      name: 'report.txt',
    });
    check(save.ok === true && save.status === 'cancelled', '假桥 save 应 cancelled');

    globalThis.window.electronAPI.acfConsole.employeeArtifactPreview = async () => {
      throw new Error('boom at stack');
    };
    const thrown = await actions.previewSessionArtifact({ sessionId: 's', executionId: 'e', name: 'a.txt' });
    check(thrown.ok === false && thrown.code === 'ipc_failed', '桥 reject 应 ipc_failed');
    check(!thrown.error.includes('boom'), '不应透出原始异常文本');
  } finally {
    delete globalThis.window;
  }
});

await test('组件护栏：SessionPaneParts 挂了预览/保存按钮与对话框，无 innerHTML', () => {
  const pane = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  check(pane.includes("tArtifact('artifact.action.preview')"), '缺预览按钮文案');
  check(pane.includes("tArtifact('artifact.action.save')"), '缺保存按钮文案');
  check(pane.includes('saveSessionArtifact'), '缺保存 IPC 调用');
  check(pane.includes('<ArtifactPreviewDialog'), '缺预览对话框');
  check(pane.includes('artifactActionAvailability'), '缺可用性判断');
  check(pane.includes('describeSaveOutcome'), '缺保存结果文案');
  check(!pane.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');
  const dialog = readFileSync(resolve(here, 'artifact-preview.tsx'), 'utf8');
  check(dialog.includes('previewSessionArtifact'), '对话框缺预览调用');
  check(dialog.includes('role="alert"'), '对话框缺错误条');
  check(!dialog.includes('dangerouslySetInnerHTML'), '对话框不得用 dangerouslySetInnerHTML');
});

console.log(`\nartifact.selftest: ${passed} passed`);
