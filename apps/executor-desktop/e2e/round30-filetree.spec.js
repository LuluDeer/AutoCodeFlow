'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R30 真 Electron e2e：文件树懒加载 / 隐藏过滤 / 截断提示 / 右键复制与预览。
 *
 * 主进程 IPC 边界 stub（round30-stub.js）记录 listWorkspaceDir 的 relDir 与
 * showHidden 载荷，并给 src 目录一次失败预算：首次展开失败 → 折叠再展开重试成功。
 * 断言只用 data-testid / role / data-*，不依赖中文文案。
 */

const { test, expect } = require('@playwright/test');
const {
  launchRound30,
  makeRound30Session,
  readRec,
  waitForRecLen,
  openInspectorFiles,
} = require('./round30-fixtures');

const DIR_ENTRIES = {
  '': [
    { name: 'src', path: 'src', type: 'dir' },
    { name: 'README.md', path: 'README.md', type: 'file', size: 128 },
    { name: '.env', path: '.env', type: 'file', size: 16, hidden: true },
  ],
  src: [
    { name: 'main.ts', path: 'src/main.ts', type: 'file', size: 48 },
    { name: 'lib', path: 'src/lib', type: 'dir' },
  ],
  'src/lib': [
    { name: 'util.ts', path: 'src/lib/util.ts', type: 'file', size: 20 },
  ],
};

const GIT_STATUS = {
  isGitRepo: true,
  branch: 'feature/r30',
  dirtyCount: 2,
  entries: [
    { path: 'src/main.ts', status: 'M', staged: false },
    { path: 'README.md', status: 'A', staged: false },
  ],
  writesEnabled: false,
  branches: ['main', 'feature/r30'],
  remotes: ['origin'],
};

const BASE_SPEC = {
  sessions: [makeRound30Session()],
  config: { agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox', uiLanguage: 'zh', gitWriteEnabled: true },
  recentWorkspaces: ['/tmp/qa-r30-ws'],
  workspaceFiles: ['README.md', 'src/main.ts', 'src/lib/util.ts', '.env'],
  dirEntries: DIR_ENTRIES,
  gitStatus: GIT_STATUS,
  fileContents: {
    'README.md': '# R30 QA workspace\n\nneedle in the readme\n',
    'src/main.ts': 'export const answer = 42;\n',
  },
};

test.describe('R30 真 Electron：文件树懒加载 / 隐藏 / 截断', () => {
  test.setTimeout(150_000);

  test('首屏只拉根目录；src 首次失败后折叠重试成功；隐藏开关带 showHidden；截断提示', async () => {
    const ctx = await launchRound30({
      ...BASE_SPEC,
      dirFailures: { src: 1 },
      dirTruncated: { '': { truncated: true, total: 450 } },
    });
    try {
      const { panel, win, app } = ctx;
      await openInspectorFiles(ctx);

      const tree = panel.locator('[data-testid="workspace-file-tree"]');
      await expect(tree).toBeVisible({ timeout: 10000 });
      const srcDir = tree.locator('[data-testid="file-tree-dir"][data-path="src"]');
      const srcItem = tree.locator('[role="treeitem"]:has([data-testid="file-tree-dir"][data-path="src"])');
      const readme = tree.locator('[data-testid="file-tree-file"][data-path="README.md"]');
      await expect(srcDir).toBeVisible();
      await expect(readme).toBeVisible();

      // 首屏只发一次 listWorkspaceDir(relDir='')，且没有提前拉子目录。
      await expect.poll(async () => (await readRec(app)).dirCalls.length).toBe(1);
      let rec = await readRec(app);
      expect(rec.dirCalls[0]).toMatchObject({ relDir: '', showHidden: false });
      expect(rec.dirCalls.some((c) => c.relDir === 'src')).toBe(false);
      // 懒加载：未展开前子文件不在 DOM。
      await expect(tree.locator('[data-testid="file-tree-file"][data-path="src/main.ts"]')).toHaveCount(0);

      // 未展开目录聚合 git 状态（src/main.ts M）→ src 行带 file-tree-dir-changed。
      await expect(srcDir.locator('[data-testid="file-tree-dir-changed"]')).toHaveAttribute('data-status', 'M');

      // 首次展开：stub 拒绝 → 展开态但无子项。
      await srcDir.click({ force: true });
      await expect(srcItem).toHaveAttribute('aria-expanded', 'true');
      await waitForRecLen(app, 'dirCalls', 2);
      rec = await readRec(app);
      expect(rec.dirCalls[1]).toMatchObject({ relDir: 'src', showHidden: false });
      await expect(tree.locator('[data-testid="file-tree-file"][data-path="src/main.ts"]')).toHaveCount(0);

      // 折叠再展开（requestDir force=true）→ 重试成功，子项出现。
      await srcDir.click({ force: true });
      await expect(srcItem).toHaveAttribute('aria-expanded', 'false');
      await srcDir.click({ force: true });
      await expect(srcItem).toHaveAttribute('aria-expanded', 'true');
      await waitForRecLen(app, 'dirCalls', 3);
      rec = await readRec(app);
      expect(rec.dirCalls[2]).toMatchObject({ relDir: 'src', showHidden: false });
      await expect(tree.locator('[data-testid="file-tree-file"][data-path="src/main.ts"]')).toBeVisible({ timeout: 10000 });
      await expect(tree.locator('[data-testid="file-tree-dir"][data-path="src/lib"]')).toBeVisible();

      // git 状态字母来自 getWorkspaceGitStatus（preload 投影后的 entries）。
      await expect(
        tree.locator('[data-testid="file-tree-file"][data-path="src/main.ts"] [data-testid="file-tree-git-status"]'),
      ).toHaveAttribute('data-status', 'M');
      await expect(
        readme.locator('[data-testid="file-tree-git-status"]'),
      ).toHaveAttribute('data-status', 'A');

      // 再展开 src/lib → 第 4 次 listWorkspaceDir(relDir='src/lib')。
      await tree.locator('[data-testid="file-tree-dir"][data-path="src/lib"]').click({ force: true });
      await waitForRecLen(app, 'dirCalls', 4);
      rec = await readRec(app);
      expect(rec.dirCalls[3]).toMatchObject({ relDir: 'src/lib', showHidden: false });
      await expect(tree.locator('[data-testid="file-tree-file"][data-path="src/lib/util.ts"]')).toBeVisible();

      // 隐藏项默认被过滤；点隐藏开关后 reloadAll 以 showHidden:true 重取已加载目录。
      await expect(tree.locator('[data-testid="file-tree-file"][data-path=".env"]')).toHaveCount(0);
      await tree.locator('[data-testid="file-tree-hidden-toggle"]').click();
      await expect.poll(async () => {
        const calls = (await readRec(app)).dirCalls;
        return calls.filter((c) => c.showHidden === true).length;
      }, { timeout: 10000 }).toBe(3);
      rec = await readRec(app);
      expect(rec.dirCalls.filter((c) => c.showHidden === true).map((c) => c.relDir).sort())
        .toEqual(['', 'src', 'src/lib']);
      await expect(tree.locator('[data-testid="file-tree-file"][data-path=".env"]')).toBeVisible({ timeout: 10000 });

      // 截断元信息（truncated:true, total:450）经 fileListMeta 透到 composer 文件选择器。
      await panel.locator('[data-testid="wb-add-file"]').click();
      await expect(panel.locator('[data-testid="wb-file-picker"]')).toBeVisible({ timeout: 10000 });
      await expect(panel.locator('[data-testid="wb-file-list-truncated"]')).toBeVisible({ timeout: 10000 });
      await panel.locator('[data-testid="wb-add-file"]').click();
      await expect(panel.locator('[data-testid="wb-file-picker"]')).toHaveCount(0);
      // 白名单：关闭后仍能正常操作树（隐藏开关仍生效，未掉进错误态）。
      await expect(tree.locator('[data-testid="file-tree-empty"]')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('右键菜单：复制路径走 clipboard 桥、预览打开 CodePreviewPane 并标记 active-preview', async () => {
    const ctx = await launchRound30({
      ...BASE_SPEC,
      gitStatusFailures: 0,
    });
    try {
      const { panel, win, app } = ctx;
      await openInspectorFiles(ctx);
      const tree = panel.locator('[data-testid="workspace-file-tree"]');
      const readme = tree.locator('[data-testid="file-tree-file"][data-path="README.md"]');
      await expect(readme).toBeVisible({ timeout: 10000 });

      // 右键 → 菜单（Radix portal 挂在 body 下，用 window 作用域取）。
      await readme.click({ button: 'right' });
      const menu = win.locator('[data-testid="file-tree-context"]');
      await expect(menu).toBeVisible({ timeout: 10000 });
      await expect(menu.locator('[data-testid="file-tree-context-preview"]')).toBeVisible();
      await expect(menu.locator('[data-testid="file-tree-context-copy-path"]')).toBeVisible();

      await menu.locator('[data-testid="file-tree-context-copy-path"]').click();
      await expect(menu).toHaveCount(0);
      await expect.poll(async () => (await readRec(app)).clipboardCalls).toContain('README.md');

      // 再右键 → 预览：真实读文件（stub readWorkspaceFile）→ CodePreviewPane。
      await readme.click({ button: 'right' });
      await expect(menu).toBeVisible();
      await menu.locator('[data-testid="file-tree-context-preview"]').click();
      await expect(menu).toHaveCount(0);
      const preview = panel.locator('[data-testid="code-preview-pane"]');
      await expect(preview).toBeVisible({ timeout: 10000 });
      await expect(preview).toHaveAttribute('data-path', 'README.md');
      await expect(preview.locator('[data-testid="code-preview-body"]')).toContainText('needle in the readme');
      await expect(readme).toHaveAttribute('data-active-preview', 'true');
      await expect(panel.locator('[data-testid="code-preview-save-as"]')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});
