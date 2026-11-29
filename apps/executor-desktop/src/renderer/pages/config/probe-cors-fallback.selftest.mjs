/**
 * 降级探测 CORS 失败路径 + 配置页 data-testid 锚点的独立自测。
 *
 * 通道：Node ≥22.6 原生解析 TS，await import('./local-model-form.ts') 跑真模块；
 * UI / e2e 侧只做静态锚点断言（真机路径由 model-autodetect.spec.js 覆盖）。
 * 运行：node src/renderer/pages/config/probe-cors-fallback.selftest.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const m = await import('./local-model-form.ts');

let checked = 0;
const check = (cond, msg) => {
  checked += 1;
  if (!cond) throw new Error(`probe-cors: ${msg}`);
};

const HINT = '浏览器直连受限，请通过主进程探测（推荐）或配置允许跨域';

// ── 1. 错误分类纯函数 ──────────────────────────────────────────────────
check(m.classifyFetchError(new TypeError('Failed to fetch')) === 'cors_or_network',
  '浏览器 CORS TypeError → cors_or_network');
check(m.classifyFetchError(new Error('NetworkError when attempting to fetch resource.')) === 'cors_or_network',
  'NetworkError 文案 → cors_or_network');
check(m.classifyFetchError(new Error('blocked by CORS policy')) === 'cors_or_network',
  'CORS policy 文案 → cors_or_network');
check(m.classifyFetchError(new Error('boom')) === 'connection-refused',
  '未知异常仍保留 connection-refused 兜底');
check(m.classifyFetchError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
  === 'connection-refused',
'带 ECONNREFUSED cause 的精确网络拒绝仍判 connection-refused（兼容既有判据）');

// ── 2. 真降级探测：fetch 抛 CORS 错 → 原因码 + 可操作文案 ──────────────
const result = await m.probeLocalModels({
  fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  timeoutMs: 100,
});
check(result.failures.length === 2, '两个默认端点的失败都保留（不静默丢弃）');
check(result.candidates.length === 0, 'CORS 失败时无候选');
check(result.failures.every((f) => f.reason === 'cors_or_network'),
  '失败原因码统一为 cors_or_network，不再误判 connection-refused');
check(result.failures.every((f) => f.detail.includes(HINT)),
  '中文 detail 含「浏览器直连受限…」引导文案');
check(m.probeFailureText(result.failures[0], 'en').includes('CORS'),
  '英文失败上屏文案含 CORS 引导');

// ── 3. 桥返回值消毒同样接受新原因码 ────────────────────────────────────
const normalized = m.normalizeProbeResult({ ok: true, data: {
  failures: [{ baseUrl: 'http://127.0.0.1:11434/v1', reason: 'cors_or_network', detail: 'x' }],
} });
check(normalized.failures[0]?.reason === 'cors_or_network',
  'normalizeProbeResult 不丢弃 cors_or_network');

// ── 4. UI 锚点 + CORS 兜底路径静态断言 ────────────────────────────────
const ui = readFileSync(`${here}LocalModelSection.tsx`, 'utf8');
for (const anchor of [
  'config-local-model-section', 'config-local-model-probe',
  'config-probe-candidate-${c.id}', 'config-probe-use-${c.id}',
  'config-probe-cors-fallback',
]) {
  check(ui.includes(anchor), `LocalModelSection 含 data-testid 锚点 ${anchor}`);
}
check(ui.includes('probeText.reason.cors_or_network'), 'CORS 原因码文案上屏');
check(ui.includes("!hasProbeBridge && probeFailures.some((f) => f.reason === 'cors_or_network')"),
  '缺探测桥 + CORS 失败才显示手动配置兜底');
check(m.localAutodetectText('zh').corsFallback.includes('手动填写'),
  '兜底提示指向在配置页手动填写 Base URL / 模型名');

// ── 5. e2e 已改用锚点 ─────────────────────────────────────────────────
const e2e = readFileSync(`${here}../../../../e2e/model-autodetect.spec.js`, 'utf8');
check(e2e.includes("getByTestId('config-local-model-section')"), 'e2e 使用分区锚点');
check(e2e.includes("getByTestId('config-local-model-probe')"), 'e2e 使用探测按钮锚点');
check(e2e.includes('[data-testid^="config-probe-candidate-"]'), 'e2e 使用候选列表锚点');
check(e2e.includes('[data-testid^="config-probe-use-"]'), 'e2e 使用使用按钮锚点');

console.log(`probe-cors fallback selftest: ${checked} checks passed`);
