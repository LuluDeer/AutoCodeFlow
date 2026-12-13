/**
 * spec-tests selftest：自动执行 local-agent/__tests__ 下两份纯 Node 断言 spec。
 *
 * 为什么需要这层：message-kinds.spec.ts / ctx-injected.test.ts 是 node:assert
 * 风格、不带 vitest 的纯断言文件，import '../view-model'（无扩展名）；直接
 * `node file.ts` 会 ERR_MODULE_NOT_FOUND。这里用项目 devDependency esbuild 把
 * 每个 spec 连同 view-model.ts 打进临时目录的 CJS，再用当前 node 执行：
 *   · 打包或执行 exit !== 0 ⇒ 抛错（本 selftest 随之非 0 退出）；
 *   · stdout/stderr 必须含各自的成功标记，否则同样抛错。
 *
 * 为什么不改 import 为 '../view-model.ts'：tsconfig.renderer.json（不在本切片
 * 写域）未开 allowImportingTsExtensions，`.ts` 扩展名 import 会让
 * `npm run typecheck:renderer` 报 TS5097；esbuild bundle 是等价且稳定的执行路径。
 *
 * 接线：renderer.selftest.mjs 入口 import 本文件，`npm run test:renderer` 自动执行。
 * （check-desktop-selftests-wired 会核对每个 *.selftest.mjs 都被入口加载。）
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const desktopRoot = resolve(root, '..', '..', '..');
const esbuildBin = resolve(
  desktopRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild',
);

/** 两份 spec 及其成功标记（标记必须由 spec 自己 console.log 输出）。 */
const SPECS = [
  { file: resolve(root, '__tests__', 'message-kinds.spec.ts'), marker: 'message-kinds.spec OK' },
  { file: resolve(root, '__tests__', 'ctx-injected.test.ts'), marker: 'ctx-injected OK' },
];

function fail(message) {
  throw new Error(`spec-tests selftest: ${message}`);
}

/** 打包并执行单个 spec；任何一步失败都抛错。 */
function runSpec(spec, workDir) {
  const outfile = resolve(workDir, `${basename(spec.file).replace(/\.ts$/, '')}.cjs`);
  const build = spawnSync(
    esbuildBin,
    [spec.file, '--bundle', '--platform=node', '--format=cjs', '--log-level=error', `--outfile=${outfile}`],
    { encoding: 'utf8', shell: process.platform === 'win32' },
  );
  if (build.error) fail(`${basename(spec.file)} 无法启动 esbuild（${esbuildBin}）：${build.error.message}`);
  if (build.status !== 0) {
    fail(`${basename(spec.file)} esbuild 打包失败（exit ${build.status}）：\n${build.stderr || build.stdout}`);
  }

  const run = spawnSync(process.execPath, [outfile], { encoding: 'utf8' });
  if (run.error) fail(`${basename(spec.file)} 无法启动 node：${run.error.message}`);
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  if (run.status !== 0) {
    fail(`${basename(spec.file)} 执行失败（exit ${run.status}）：\n${output}`);
  }
  if (!output.includes(spec.marker)) {
    fail(`${basename(spec.file)} 未输出成功标记「${spec.marker}」：\n${output}`);
  }
  process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
}

const workDir = mkdtempSync(resolve(tmpdir(), 'acf-spec-tests-'));
try {
  for (const spec of SPECS) runSpec(spec, workDir);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
console.log('spec-tests selftest OK');
