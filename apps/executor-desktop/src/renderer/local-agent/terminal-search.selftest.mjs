/**
 * 底部终端本地能力纯函数自检：搜索命中、上下回环、自动滚动判据、输出折叠、组件源码接线。
 * 运行：node src/renderer/local-agent/terminal-search.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
let checks = 0;

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`terminal-search selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const eq = (got, want, msg) => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};
const ok = (value, msg) => {
  checks += 1;
  assert.ok(value, msg);
};

const search = loadTsModule(resolve(here, 'terminal-search.ts'));

// ① 空 query / 纯空白：0 命中，current 边界是 -1，不是匹配所有行。
for (const query of ['', '   ', '\t\n']) {
  const result = search.findTerminalMatches(['error', 'ok'], query);
  eq(result.indices, [], `空 query ${JSON.stringify(query)} 不应命中`);
  eq(result.count, 0, '空 query count=0');
  eq(result.current, -1, '空 query current=-1');
  eq(result.currentIndex, -1, '空 query currentIndex=-1');
  eq(result.prev, -1, '空 query prev=-1');
  eq(result.next, -1, '空 query next=-1');
}

// ② 大小写不敏感 + 多命中按行号升序；对象行与字符串行同语义。
{
  const lines = ['first ERROR', 'ok', 'Error again', 'warning', 'error at end'];
  const result = search.findTerminalMatches(lines, 'error');
  eq(result.indices, [0, 2, 4], '多命中按原行顺序排列');
  eq(result.count, 3, 'count 等于命中行数');
  eq(result.current, 0, '默认 current 是第一条');
  eq(result.currentIndex, 0, 'currentIndex 指向原行下标');
  eq(result.prev, 2, '第一条的 prev 回环到最后');
  eq(result.next, 1, '第一条的 next 指向第二条');
  eq(search.findTerminalMatches(lines, 'ERROR').indices, [0, 2, 4], 'query 大小写不敏感');
  eq(search.findTerminalMatches(lines.map((text) => ({ text })), 'error').indices, [0, 2, 4], '对象行可匹配');
  eq(search.findTerminalMatches(['[error] literal'], '[error]').indices, [0], 'query 按字面量匹配');
  eq(search.findTerminalMatches(['no hit'], 'zzz').count, 0, '无命中 count=0');
  eq(search.findTerminalMatches(lines, 'error', 99).current, 2, 'current 过大夹到末位');
  eq(search.findTerminalMatches(lines, 'error', -5).current, 0, 'current 为负夹到 0');
}

// ③ 连续空格：两边折叠成单空格并 trim；连续空白 query 与单空格等价。
{
  const lines = ['prefix Foo    BAR suffix', 'foobar', 'foo bar'];
  eq(search.findTerminalMatches(lines, '  foo   bar ').indices, [0, 2], '连续空格/前导尾随空白归一');
  eq(search.findTerminalMatches(['no space'], 'nospace').count, 0, '空格不是可忽略字符');
}

// ④ prev / next 回环与空集边界。
{
  eq(search.nextTerminalMatch(2, 3), 0, 'next 末位回 0');
  eq(search.prevTerminalMatch(0, 3), 2, 'prev 首位回末位');
  eq(search.nextTerminalMatch(0, 1), 0, '单命中 next 还是自己');
  eq(search.prevTerminalMatch(0, 1), 0, '单命中 prev 还是自己');
  eq(search.nextTerminalMatch(0, 0), -1, '无命中 next=-1');
  eq(search.prevTerminalMatch(0, 0), -1, '无命中 prev=-1');
}

// ⑤ shouldAutoScroll：恰好等于阈值算贴底（含边界），多 0.01 就不算。
{
  ok(search.shouldAutoScroll(776, 1000, 200, 24), '剩余 24px = 阈值 → true');
  ok(!search.shouldAutoScroll(775, 1000, 200, 24), '剩余 25px > 阈值 → false');
  ok(search.shouldAutoScroll(800, 1000, 200, 24), '滚到最底 → true');
  ok(search.shouldAutoScroll(0, 100, 200, 24), '内容不足一屏 → true');
  ok(search.shouldAutoScroll(776, 1000, 200, 24.01), '阈值可配置');
  ok(!search.shouldAutoScroll(0, 1000, 200, 24), '顶部不是贴底');
  ok(search.shouldAutoScroll(0, 1000, 200, 0) === false, 'threshold=0 仅最底');
  eq(search.TERMINAL_AUTO_SCROLL_THRESHOLD, 24, '默认阈值 24');
}

// ⑥ fold：长输出分组统计、collapsed 切回逐行后不丢行、顺序不变。
{
  const lines = Array.from({ length: 30 }, (_, index) => ({ id: `l-${index}`, text: `line ${index}`, tone: 'default' }));
  const collapsed = search.foldTerminalOutput(lines, { collapsed: true, threshold: 20, context: 3 });
  eq(collapsed.totalCount, 30, 'fold totalCount 保留原总数');
  eq(collapsed.groups.length, 1, '长输出产生一个折叠组');
  eq(collapsed.groups[0].count, 24, '组统计 count=30-3-3=24');
  eq(collapsed.groups[0].start, 3, '组 start=上下文之后');
  eq(collapsed.groups[0].end, 27, '组 end=尾部上下文之前');
  eq(collapsed.hiddenCount, 24, 'hiddenCount 等于组 count');
  eq(collapsed.visibleCount, 6, 'visibleCount 是首尾上下文 6 行');
  eq(collapsed.rows.filter((row) => row.kind === 'group').length, 1, 'rows 含 1 个可渲染折叠组');

  const restored = [];
  for (const row of collapsed.rows) {
    if (row.kind === 'line') restored.push(row.line);
    else restored.push(...row.group.lines);
  }
  eq(restored.length, lines.length, '折叠后展开可还原总行数');
  eq(restored.map((line) => line.id), lines.map((line) => line.id), '折叠/展开不丢行且顺序不变');
  ok(restored.every((line, index) => line === lines[index]), 'group.lines 保留原对象引用');

  const expanded = search.foldTerminalOutput(lines, { collapsed: false, threshold: 20, context: 3 });
  eq(expanded.rows.length, 30, 'collapsed=false 逐行展开 30 行');
  eq(expanded.rows.map((row) => row.lineIndex), lines.map((_, index) => index), 'lineIndex 对应原行号');
  eq(expanded.hiddenCount, 0, '展开后 hiddenCount=0');
  eq(expanded.groups.length, 1, 'groups 仍提供候选统计，供 UI 判可折叠');

  const short = search.foldTerminalOutput(lines.slice(0, 10), { threshold: 20 });
  eq(short.groups, [], '短输出不产生折叠组');
  eq(short.rows.length, 10, '短输出原样逐行返回');
  const noContext = search.foldTerminalOutput(lines, { threshold: 20, context: 0 });
  eq(noContext.rows[0].kind, 'group', 'context=0 时整段成为折叠组');
  eq(noContext.groups[0].count, 30, 'context=0 组 count 覆盖全量');
}

// ⑦ 本地文案 zh/en 成对，跟随注入 locale。
{
  let locale = 'zh';
  const texts = loadTsModule(resolve(here, 'terminal-search-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale },
  });
  eq(Object.keys(texts.TERMINAL_SEARCH_ZH).sort(), Object.keys(texts.TERMINAL_SEARCH_EN).sort(), 'zh/en 键一致');
  eq(texts.terminalSearchT('terminalSearch.scrollBottom'), '回到底部', 'zh 回到底部文案');
  eq(texts.terminalSearchTForLocale('en', 'terminalSearch.scrollBottom'), 'Back to bottom', 'en 回到底部文案');
  eq(texts.terminalSearchTForLocale('zh', 'terminalSearch.folded', 7), '已折叠 7 行，点击展开', '折叠组文案带计数');
  locale = 'en';
  eq(texts.terminalSearchT('terminalSearch.fold'), 'Fold long output', '跟随 locale');
}

// ⑧ 组件源码接线断言（不渲染 DOM）：测试 id、快捷键、当前命中、滚动到可见区域、helper 调用。
{
  const pane = readFileSync(resolve(here, 'components/BottomTerminalPane.tsx'), 'utf8');
  const testIds = [
    'wb-terminal-search', 'wb-terminal-search-input', 'wb-terminal-search-count',
    'wb-terminal-search-prev', 'wb-terminal-search-next', 'wb-terminal-search-clear',
    'wb-terminal-scroll-bottom', 'wb-terminal-fold-toggle', 'wb-terminal-match', 'wb-terminal-fold-group',
  ];
  for (const id of testIds) {
    ok(pane.includes(`"${id}"`) || pane.includes(`'${id}'`), `组件接线 data-testid: ${id}`);
  }
  for (const name of ['findTerminalMatches', 'foldTerminalOutput', 'shouldAutoScroll']) {
    ok(pane.includes(name), `组件引用纯 helper: ${name}`);
  }
  ok(pane.includes("data-current={isCurrentMatch ? 'true' : undefined}"), '当前命中写 data-current=true');
  ok(pane.includes('scrollIntoView({ block: \'center\' })'), '当前命中滚动到可见区域');
  ok(pane.includes('event.ctrlKey || event.metaKey'), 'pane 内 Ctrl/Cmd+F 接线');
  ok(pane.includes("event.key.toLowerCase() === 'f'"), 'Ctrl/Cmd+F 判键');
  ok(pane.includes("event.key === 'Escape'"), 'Escape 关闭搜索');
  ok(pane.includes('event.shiftKey ? -1 : 1'), 'Shift+Enter 上一条 / Enter 下一条');
  ok(pane.includes('event.nativeEvent.isComposing'), 'IME 组合态不劫持 Enter');
  ok(pane.includes('onKeyDown={handlePaneKeyDown}'), '快捷键挂在 pane 自身 onKeyDown（非全局 listener）');
  ok(!pane.includes("document.addEventListener('keydown'") && !pane.includes("window.addEventListener('keydown'"), '不注册全局 keydown');
  ok(pane.includes('collapsed: foldCollapsed && !searchOpen'), '搜索时展开全部，命中不被折叠遮挡');
  ok(pane.includes('TERMINAL_AUTO_SCROLL_THRESHOLD'), '滚动判据引用共享阈值');
  ok(pane.includes('useTerminalViewTools(displayedLines, open, mode)'), '搜索/折叠状态均在组件内部');
  const propsBlock = pane.match(/export interface BottomTerminalPaneProps \{([\s\S]*?)\n\}/)?.[1] ?? '';
  ok(!/search|fold|scroll/i.test(propsBlock), 'BottomTerminalPaneProps 保持向后兼容，无新增 prop');
  ok(pane.includes('<Input') && pane.includes('<Badge') && pane.includes('<IconButton') && pane.includes('<Button'), '新控件走 ui 原语');
  ok(!pane.includes('antd'), '不引入 antd');
  console.log(`ok - ${checks} checks · terminal-search selftest passed`);
}
