'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R30 真 Electron e2e：Git 状态失败 → 重试 → 成功；Git 行右键菜单反馈；
 * 文件预览「另存为」成功 / 取消 / 超限。
 *
 * stub 在主进程 IPC 边界给 getWorkspaceGitStatus 两次失败预算（文件树首载 +
 * 切到 Git 子视图各一次），第三次成功；file:export-text 按队列返回结果。
 * 断言读真实过桥载荷（globalThis.__r30），不依赖中文文案锚点。
 */

const { test, expect } = require('@playwright/test');
const {
  launchRound30,
  makeRound30Session,
  readRec,
  waitForRecLen,
  openInspectorFiles,
} = require('./round30-fixtures');

const FILE_TEXT = 'export const answer = 42;\n// r30 save-as content\n';
const DIFF = [
  'diff --git a/src/main.ts b/src/main.ts',
  '--- a/src/main.ts',
  '+++ b/src/main.ts',
  '@@ -1 +1,2 @@',
  '-export const answer = 41;',
  '+export const answer = 42;',
  '+// r30 save-as content',
  '',
].join('\n');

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

function baseSpec(extra = {}) {
  return {
    sessions: [makeRound30Session()],
    config: { agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox', uiLanguage: 'zh', gitWriteEnabled: true },
    recentWorkspaces: ['/tmp/qa-r30-ws'],
    workspaceFiles: ['README.md', 'src/main.ts'],
    dirEntries: {
      '': [
        { name: 'src', path: 'src', type: 'dir' },
        { name: 'README.md', path: 'README.md', type: 'file', size: 64 },
      ],
      src: [{ name: 'main.ts', path: 'src/main.ts', type: 'file', size: FILE_TEXT.length }],
    },
    gitStatus: GIT_STATUS,
    gitDiff: { path: 'src/main.ts', diff: DIFF, truncated: false, totalLines: 7 },
    fileContents: {
      'README.md': '# R30 QA workspace\n',
      'src/main.ts': FILE_TEXT,
    },
    ...extra,
  };
}

test.describe('R30 真 Electron：Git 状态失败重试 / 右键菜单 / 预览另存为', () => {
  test.setTimeout(150_000);

  test('getWorkspaceGitStatus 连续失败 → 错误态可读 → 点重试成功；Git 行右键复制路径有可见反馈', async () => {
    const ctx = await launchRound30(baseSpec({
      gitStatusFail: true,
      gitStatusError: 'git status unavailable (r30 stub)',
    }));
    try {
      const { panel, win, app } = ctx;
      await openInspectorFiles(ctx);

      // 文件树首载已经发过 git 状态请求（失败态：fail 开关一直开着）。
      await expect.poll(async () => (await readRec(app)).gitStatusCalls.length, { timeout: 10000 })
        .toBeGreaterThan(0);
      await panel.locator('[data-testid="inspector-files-view-git"]').click();

      // 切到 Git 子视图 → 仍失败 → 错误态（不得误报「不是 Git 仓库」）。
      const alert = panel.locator('[data-testid="git-status-error-alert"]');
      await expect(alert).toBeVisible({ timeout: 10000 });
      await expect(alert).toContainText('git status unavailable (r30 stub)');
      await expect(panel.locator('[data-testid="git-status-error"]')).toBeVisible();
      await expect(panel.locator('[data-testid="git-status-non-repo"]')).toHaveCount(0);
      await expect(panel.locator('[data-testid="git-status-retry"]')).toBeEnabled();

      const before = (await readRec(app)).gitStatusCalls.length;
      expect(before).toBeGreaterThanOrEqual(1);
      expect((await readRec(app)).gitStatusCalls.every((c) => c.sessionId === 'qa-ia-session')).toBe(true);

      // 放开 stub 的失败开关后点重试 → 新请求成功：错误消失，真实 status 渲染。
      await app.evaluate(() => { globalThis.__r30.gitStatusFail = false; });
      await panel.locator('[data-testid="git-status-retry"]').click();
      await expect.poll(async () => (await readRec(app)).gitStatusCalls.length, { timeout: 10000 })
        .toBeGreaterThan(before);
      await expect(panel.locator('[data-testid="git-status-error"]')).toHaveCount(0, { timeout: 10000 });
      const pane = panel.locator('[data-testid="git-status-pane"]');
      await expect(pane).toBeVisible({ timeout: 10000 });
      await expect(pane).toContainText('feature/r30');
      await expect(pane.locator('[data-testid="git-status-entry"]')).toHaveCount(2);
      await expect(pane.locator('[data-testid="git-status-entry"][data-path="src/main.ts"]')).toHaveAttribute('data-status', 'M');
      await expect(pane.locator('[data-testid="git-status-entry"][data-path="README.md"]')).toHaveAttribute('data-status', 'A');

      // 右键 Git 行 → 菜单 → 复制相对路径 → clipboard 桥收到路径 + 可见成功反馈。
      const entry = pane.locator('[data-testid="git-status-entry"][data-path="src/main.ts"]');
      await entry.click({ button: 'right' });
      const menu = win.locator('[data-testid="git-review-context"]');
      await expect(menu).toBeVisible({ timeout: 10000 });
      await expect(menu.locator('[data-testid="git-review-context-copy-path"]')).toBeVisible();
      await expect(menu.locator('[data-testid="git-review-context-reveal"]')).toBeVisible();
      await menu.locator('[data-testid="git-review-context-copy-path"]').click();
      await expect(menu).toHaveCount(0);
      await expect.poll(async () => (await readRec(app)).clipboardCalls).toContain('src/main.ts');
      const feedback = panel.locator('[data-testid="git-review-context-feedback"]');
      await expect(feedback).toBeVisible({ timeout: 10000 });
      await expect(feedback).toHaveAttribute('data-tone', 'ok');
      await expect(feedback).toContainText('src/main.ts');

      // Esc 关闭右键菜单（键盘可达）。
      await entry.click({ button: 'right' });
      await expect(menu).toBeVisible();
      await win.keyboard.press('Escape');
      await expect(menu).toHaveCount(0, { timeout: 10000 });
    } finally {
      await ctx.close();
    }
  });

  test('预览另存为：成功提示 → 取消静默 → 超限报错；exportTextFile 载荷含正文与建议文件名', async () => {
    const ctx = await launchRound30(baseSpec({
      exportResults: [
        { ok: true, path: '/tmp/qa-r30-export/src/main.ts' },
        { canceled: true },
        { ok: false, tooLarge: true },
      ],
    }));
    try {
      const { panel, app } = ctx;
      await openInspectorFiles(ctx);
      await panel.locator('[data-testid="inspector-files-view-git"]').click();
      const pane = panel.locator('[data-testid="git-status-pane"]');
      await expect(pane).toBeVisible({ timeout: 10000 });
      await pane.locator('[data-testid="git-status-entry"][data-path="src/main.ts"]').click();

      const preview = panel.locator('[data-testid="code-preview-pane"]');
      await expect(preview).toBeVisible({ timeout: 10000 });
      await expect(preview).toHaveAttribute('data-path', 'src/main.ts');
      await expect(preview.locator('[data-testid="code-preview-body"]')).toContainText('r30 save-as content');
      // 点击 Git 行同时打开单文件 diff 审阅（stub 返回统一 diff）。
      await expect(panel.locator('[data-testid="git-change-review-pane"]')).toBeVisible({ timeout: 10000 });

      const save = preview.locator('[data-testid="code-preview-save-as"]');
      const notice = preview.locator('[data-testid="code-preview-save-as-notice"]');
      await expect(save).toBeVisible();
      await expect(save).toBeEnabled();

      // 1) 成功：真实 exportTextFile 载荷 + 成功提示（role=status）。
      await save.click();
      await waitForRecLen(app, 'exportCalls', 1);
      let calls = (await readRec(app)).exportCalls;
      expect(calls[0].suggestedFilename).toBe('main.ts');
      expect(calls[0].content).toBe(FILE_TEXT);
      await expect(notice).toBeVisible({ timeout: 10000 });
      await expect(notice).toHaveAttribute('role', 'status');
      await expect(notice).toContainText('/tmp/qa-r30-export/src/main.ts');

      // 2) 取消：无提示（上一轮成功提示被清掉），不再多报错。
      await save.click();
      await waitForRecLen(app, 'exportCalls', 2);
      await expect(notice).toHaveCount(0, { timeout: 10000 });
      await expect(preview.locator('[data-testid="code-preview-save-as-notice"]')).toHaveCount(0);

      // 3) 超限：错误提示（role=alert）。
      await save.click();
      await waitForRecLen(app, 'exportCalls', 3);
      await expect(notice).toBeVisible({ timeout: 10000 });
      await expect(notice).toHaveAttribute('role', 'alert');
      await expect(save).toBeEnabled();

      calls = (await readRec(app)).exportCalls;
      expect(calls.length).toBe(3);
      expect(calls.every((c) => c.content === FILE_TEXT && c.suggestedFilename === 'main.ts')).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
