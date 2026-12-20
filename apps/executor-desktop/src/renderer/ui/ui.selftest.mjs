/**
 * UI 原语层自检（src/renderer/ui/ui.selftest.mjs）
 *
 * 验证统一设计系统（Tailwind v4 + Radix UI + lucide-react）的入口结构与导出契约：
 *   1. `ui/{index.ts,primitives.tsx,overlays.tsx,cn.ts}` 均存在且非空
 *   2. `ui/index.ts` 导出全部核心原语与浮层组件（Button / Badge / StatusDot / Card /
 *      Input / Textarea / NativeSelect / Switch / Dialog / SheetContent / Popover /
 *      Tooltip / DropdownMenu / Tabs 等）
 *   3. `cn()` 运行时合并去重 Tailwind 类名正常
 *   4. `main.tsx` 导入 `./styles/globals.css` 并以 `<ErrorBoundary><App /></ErrorBoundary>` 挂载
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clsx } from 'clsx';
import { extendTailwindMerge, twMerge } from 'tailwind-merge';

const uiDir = resolve(import.meta.dirname);
const rendererDir = resolve(uiDir, '..');
const ts = (await import('typescript')).default;

// 1. 四个核心模块必须存在
const requiredFiles = ['index.ts', 'primitives.tsx', 'overlays.tsx', 'cn.ts'];
for (const file of requiredFiles) {
  const full = resolve(uiDir, file);
  assert.ok(existsSync(full), `缺少 UI 核心文件: src/renderer/ui/${file}`);
  assert.ok(readFileSync(full, 'utf8').trim().length > 0, `UI 核心文件为空: ${file}`);
}

const indexSrc = readFileSync(resolve(uiDir, 'index.ts'), 'utf8');
const primitivesSrc = readFileSync(resolve(uiDir, 'primitives.tsx'), 'utf8');
const overlaysSrc = readFileSync(resolve(uiDir, 'overlays.tsx'), 'utf8');

// 2. index.ts 必须导出预期原语与浮层组件，且在对应源文件中真实定义
const expectedPrimitives = [
  'Button',
  'buttonVariants',
  'IconButton',
  'iconButtonVariants',
  'Badge',
  'badgeVariants',
  'StatusDot',
  'Card',
  'Input',
  'Textarea',
  'NativeSelect',
  'Switch',
  'Separator',
  'Kbd',
  'Spinner',
  'Field',
  'SectionHeader',
];

const expectedOverlays = [
  'Dialog',
  'DialogTrigger',
  'DialogClose',
  'DialogContent',
  'DialogHeader',
  'DialogTitle',
  'DialogDescription',
  'DialogFooter',
  'SheetContent',
  'Popover',
  'PopoverTrigger',
  'PopoverClose',
  'PopoverContent',
  'TooltipProvider',
  'Tooltip',
  'TooltipTrigger',
  'TooltipContent',
  'DropdownMenu',
  'DropdownMenuTrigger',
  'DropdownMenuContent',
  'DropdownMenuItem',
  'DropdownMenuSeparator',
  'Tabs',
  'TabsList',
  'TabsTrigger',
  'TabsContent',
];

assert.match(indexSrc, /export\s*\{\s*cn\s*\}\s*from\s*['"]\.\/cn['"]/, 'ui/index.ts 必须重导出 cn');

for (const name of expectedPrimitives) {
  assert.ok(
    new RegExp(`\\b${name}\\b`).test(indexSrc),
    `ui/index.ts 缺少原语导出: ${name}`,
  );
  assert.ok(
    new RegExp(`export\\s+(?:const|function)\\s+${name}\\b`).test(primitivesSrc),
    `ui/primitives.tsx 缺少导出定义: ${name}`,
  );
}

// IconButton：必填 label 必须同时落到 aria-label 与内置 Tooltip 文案
assert.match(primitivesSrc, /aria-label=\{label\}/, 'IconButton 必须把 label 渲染为 aria-label');
assert.match(primitivesSrc, /<TooltipContent[\s\S]*?>\{label\}<\/TooltipContent>/, 'IconButton 必须内置 Tooltip 展示 label');

for (const name of expectedOverlays) {
  assert.ok(
    new RegExp(`\\b${name}\\b`).test(indexSrc),
    `ui/index.ts 缺少浮层导出: ${name}`,
  );
  assert.ok(
    new RegExp(`export\\s+(?:const|function)\\s+${name}\\b`).test(overlaysSrc),
    `ui/overlays.tsx 缺少导出定义: ${name}`,
  );
}

// 3. 运行时验证 cn() 合并与 Tailwind 冲突覆盖
{
  const cnJs = ts.transpileModule(readFileSync(resolve(uiDir, 'cn.ts'), 'utf8'), {
    fileName: 'cn.ts',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', cnJs)(mod.exports, mod, (spec) => {
    if (spec === 'clsx') return { clsx };
    if (spec === 'tailwind-merge') return { extendTailwindMerge, twMerge };
    throw new Error(`ui.selftest: unexpected dependency in cn.ts: ${spec}`);
  });
  const { cn } = mod.exports;
  assert.equal(typeof cn, 'function');
  assert.equal(cn('px-2', 'px-4', false && 'hidden', 'text-xs'), 'px-4 text-xs');
  // 自定义动态字阶与文字颜色是两个冲突组，不能被 tailwind-merge 互相吞掉
  assert.equal(cn('text-ui-xs text-fg-muted'), 'text-ui-xs text-fg-muted');
  assert.equal(cn('text-ui-sm text-ui-xs text-fg-muted'), 'text-ui-xs text-fg-muted');
}

// 4. main.tsx 入口契约：导入 ./styles/globals.css 并用 <ErrorBoundary><App /></ErrorBoundary> 渲染
const mainSrc = readFileSync(resolve(rendererDir, 'main.tsx'), 'utf8');
assert.match(mainSrc, /import\s+['"]\.\/styles\/globals\.css['"]/, 'main.tsx 必须导入 ./styles/globals.css');
assert.match(
  mainSrc,
  /<ErrorBoundary>\s*<App\s*\/>\s*<\/ErrorBoundary>/,
  'main.tsx 必须以 <ErrorBoundary><App /></ErrorBoundary> 挂载应用',
);

console.log(
  `ui.selftest: passed (${requiredFiles.length} core files, ${expectedPrimitives.length} primitives, ${expectedOverlays.length} overlays, cn runtime, main.tsx entry)`,
);
