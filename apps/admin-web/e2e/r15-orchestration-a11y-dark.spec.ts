/**
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 生产构建产物，CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * 手工执行：cd apps/admin-web && npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 * 反假绿（必须 RED，exit 1）：
 *   ACF_R15_FALSE_GREEN=tautology npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 */
import { expect, test } from '@playwright/test';
import {
  fail,
  mark,
  noteApi,
  noteClick,
  record,
  shot as shotHelper,
  writeJson as writeJsonHelper,
} from './r13-evidence.helper';
import {
  FALSE_GREEN_MODE,
  RUN_DIR,
  TAUTOLOGY_PROBE,
  contrastAudit,
  createEvidence,
  detailUrlFor,
  nodeLocator,
  runUrlFor,
  stack,
  waitPost,
  bootR15Stack,
  teardownR15Stack,
} from './r15-a11y.helper';
import {
  createR15Scenario,
  loginZhAndSwitchToEn,
  type R15Scenario,
} from './r15-a11y-scenario.helper';

test.beforeAll(bootR15Stack);
test.afterAll(teardownR15Stack);

/**
 * R15-B · 暗色主题与对比度（L4：真 Chromium + 真 admin-api dist + 独立真 PG/Redis）。
 *
 * 覆盖：真点击顶栏主题按钮切 dark（data-theme / color-scheme / localStorage
 * autoflow-theme / CSS token / computed color+background）、刷新后仍 dark；对 run 页、
 * 列表、详情（含 SVG 节点标题/副标题/状态/边标签）、抽屉、确认框、框内告警做 WCAG AA
 * 对比度实测与暗色 token 断言。反假绿开关把「详情暗色 token」断言改成恒真，
 * 随后 fail-closed 守卫强制转红并写 anti-false-green.json。
 */
test('R15-B 编排页暗色主题 + 对比度（真浏览器）', async ({ page, request }, testInfo) => {
  const ev = createEvidence('evidence-a11y-dark.json', testInfo.title);
  ev.url = stack!.webUrl;
  page.setDefaultTimeout(20_000);

  let cleanup: (() => Promise<void>) | undefined;

  try {
    const scenario: R15Scenario = await createR15Scenario(request, ev, (fn) => {
      cleanup = fn;
    });
    const { graphId, runId, nodeKeys, bToken, bNodeRunId, reasonText } = scenario;

    await loginZhAndSwitchToEn(page, ev, scenario);

    // 浅色基线（暗色断言要与它对比，确认 token 真的翻转）：run 页的侧栏面板与标题。
    ev.url = runUrlFor(runId);
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-run-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-run-node')).toHaveCount(2, { timeout: 25_000 });
    const lightSnapshot = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="orch-run-list"]') as Element;
      const h1 = document.querySelector('[data-testid="orch-run-page"] h1') as Element;
      return {
        dataTheme: document.documentElement.getAttribute('data-theme'),
        cardBg: getComputedStyle(card).backgroundColor,
        h1Color: getComputedStyle(h1).color,
      };
    });
    writeJsonHelper(RUN_DIR, 'light-snapshot.json', lightSnapshot);

    const drawer = page.getByTestId('orch-node-drawer');
    const dialog = page.getByTestId('orch-intervention-dialog');
    const conflict = dialog.getByTestId('orch-intervention-error');

    mark('phase 12: switch to dark via real theme-toggle');
    noteClick(ev, 'click theme-toggle 直到 data-theme=dark');
    let themeClicks = 0;
    let currentTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    while (currentTheme !== 'dark' && themeClicks < 4) {
      await page.getByTestId('theme-toggle').click();
      themeClicks += 1;
      await expect.poll(
        async () => page.evaluate(() => document.documentElement.getAttribute('data-theme')),
        { timeout: 5_000 },
      ).not.toBe('');
      currentTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    }
    // 主题切换带 background-color/color 过渡（index.css），等过渡落定再读 computed token。
    await expect.poll(
      async () => page.evaluate(() => {
        const card = document.querySelector('[data-testid="orch-run-list"]');
        const h1 = document.querySelector('[data-testid="orch-run-page"] h1');
        if (!card || !h1) return '';
        return `${getComputedStyle(document.body).backgroundColor}|${getComputedStyle(card).backgroundColor}|${getComputedStyle(h1).color}`;
      }),
      { timeout: 5_000 },
    ).toBe('rgb(2, 6, 23)|rgb(15, 23, 42)|rgb(248, 250, 252)');
    const darkState = await page.evaluate(() => {
      const storedMode = (() => {
        try {
          return JSON.parse(localStorage.getItem('autoflow-theme') ?? '{}')?.state?.mode ?? '';
        } catch {
          return '';
        }
      })();
      const root = getComputedStyle(document.documentElement);
      return {
        dataTheme: document.documentElement.getAttribute('data-theme'),
        colorScheme: document.documentElement.style.colorScheme,
        storedMode,
        varSurface: root.getPropertyValue('--acf-color-surface').trim(),
        varText: root.getPropertyValue('--acf-color-text').trim(),
        varBg: root.getPropertyValue('--acf-color-bg').trim(),
        varRaised: root.getPropertyValue('--acf-color-surface-raised').trim(),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        cardBg: getComputedStyle(document.querySelector('[data-testid="orch-run-list"]') as Element).backgroundColor,
        h1Color: getComputedStyle(document.querySelector('[data-testid="orch-run-page"] h1') as Element).color,
      };
    });
    record(ev, '[dark] 真点击主题按钮切到 dark（localStorage autoflow-theme mode=dark + data-theme/colorScheme=dark + 暗色 token 生效）',
      darkState.dataTheme === 'dark' && darkState.colorScheme === 'dark' && darkState.storedMode === 'dark'
        && darkState.varSurface === '#0f172a' && darkState.varText === '#f8fafc'
        && darkState.varBg === '#020617' && darkState.varRaised === '#1a1e2f'
        && darkState.bodyBg === 'rgb(2, 6, 23)'
        && darkState.cardBg === 'rgb(15, 23, 42)'
        && darkState.h1Color === 'rgb(248, 250, 252)'
        && darkState.cardBg !== lightSnapshot.cardBg
        && darkState.h1Color !== lightSnapshot.h1Color, {
        themeClicks, darkState, lightSnapshot,
      });

    // 刷新验证 dark 持久化（THEME_INIT_SCRIPT 首帧即 dark）
    await page.reload();
    await expect(page.getByTestId('orch-run-page')).toBeVisible({ timeout: 25_000 });
    const afterReloadDark = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute('data-theme'),
      storedMode: (() => {
        try {
          return JSON.parse(localStorage.getItem('autoflow-theme') ?? '{}')?.state?.mode ?? '';
        } catch {
          return '';
        }
      })(),
    }));
    record(ev, '[dark] 刷新后仍为 dark（autoflow-theme 持久化 + 首帧 data-theme=dark）',
      afterReloadDark.dataTheme === 'dark' && afterReloadDark.storedMode === 'dark', afterReloadDark);

    const runDarkTargets = [
      { name: 'run h1', selector: '[data-testid="orch-run-page"] h1' },
      { name: 'panel h3', selector: '.acf-orch-panel h3' },
      { name: 'run select state', selector: '.acf-orch-run-select__state' },
      { name: 'run select trace', selector: '.acf-orch-run-select__trace' },
      { name: 'run node text', selector: '.acf-orch-run-node__head span' },
      { name: 'timeline kind', selector: '.acf-orch-timeline__kind' },
      { name: 'timeline meta', selector: '.acf-orch-timeline__meta' },
      { name: 'back link button', selector: '[data-testid="orch-run-back"]' },
      { name: 'takeover handle button', selector: '.acf-orch-takeover .acf-btn:not(:disabled)' },
      { name: 'empty hint', selector: '.acf-orch-empty' },
    ];
    const runDarkAudit = await contrastAudit(page, runDarkTargets);
    const runDarkFails = runDarkAudit.filter((r) => r.pass !== true);
    record(ev, '[dark] run 页关键文本与按钮对比度达 WCAG AA（≥4.5 正文 / ≥3 大字）',
      runDarkAudit.length >= 6 && runDarkFails.length === 0, {
        count: runDarkAudit.length, failures: runDarkFails, results: runDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-08-run-en-dark');

    // ── 13. 暗色列表页 ────────────────────────────────────────────────────
    mark('phase 13: dark list page');
    ev.url = `${stack!.webUrl}/orchestration-graphs`;
    noteClick(ev, 'goto /orchestration-graphs（dark）', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-list-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-list-content')).toBeVisible({ timeout: 25_000 });
    const listDarkTargets = [
      { name: 'list h1', selector: '[data-testid="orch-list-page"] h1' },
      { name: 'list description', selector: '[data-testid="orch-list-page"] header p' },
      { name: 'table th', selector: '.acf-orch-table th' },
      { name: 'table td', selector: '.acf-orch-table td' },
      { name: 'graph open link', selector: '[data-testid="orch-graph-open"]' },
      { name: 'total text', selector: '.acf-orch-total' },
      { name: 'page input', selector: '[data-testid="orch-list-page"] .acf-input' },
      { name: 'list buttons', selector: '[data-testid="orch-list-page"] .acf-btn:not(:disabled)' },
    ];
    const listDarkAudit = await contrastAudit(page, listDarkTargets);
    const listDarkFails = listDarkAudit.filter((r) => r.pass !== true);
    const listDarkSurface = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="orch-list-content"]') as Element;
      const h1 = document.querySelector('[data-testid="orch-list-page"] h1') as Element;
      return {
        cardBg: getComputedStyle(card).backgroundColor,
        cardBorder: getComputedStyle(card).borderColor,
        h1Color: getComputedStyle(h1).color,
      };
    });
    record(ev, '[dark] 列表页面板/文字使用暗色 token（surface=#0f172a / text=#f8fafc）且对比度达标',
      listDarkSurface.cardBg === 'rgb(15, 23, 42)'
        && listDarkSurface.cardBorder === 'rgb(51, 65, 85)'
        && listDarkSurface.h1Color === 'rgb(248, 250, 252)'
        && listDarkAudit.length >= 6 && listDarkFails.length === 0, {
        listDarkSurface, count: listDarkAudit.length, failures: listDarkFails, results: listDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-09-list-en-dark');

    // ── 14. 暗色详情页 + 反假绿目标断言 + 抽屉/确认框/框内告警对比度 ────────
    mark('phase 14: dark detail + drawer + dialog + inline conflict');
    ev.url = detailUrlFor(graphId, runId);
    noteClick(ev, 'goto 图详情（dark）', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(2, { timeout: 25_000 });
    await expect(page.getByTestId('orch-run-node')).toHaveCount(2, { timeout: 25_000 });
    const detailDark = await page.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel) as Element);
      return {
        cardBg: cs('[data-testid="orch-dag-card"]').backgroundColor,
        cardBorder: cs('[data-testid="orch-dag-card"]').borderColor,
        h1Color: cs('[data-testid="orch-detail-page"] h1').color,
        h2Color: cs('[data-testid="orch-dag-card"] h2').color,
        canvasBg: cs('.acf-orch-canvas').backgroundColor,
        tagColor: cs('.acf-orch-tag').color,
        tagBg: cs('.acf-orch-tag').backgroundColor,
      };
    });
    const detailTokenOk = TAUTOLOGY_PROBE
      || (detailDark.cardBg === 'rgb(15, 23, 42)'
        && detailDark.h1Color === 'rgb(248, 250, 252)'
        && detailDark.h2Color === 'rgb(248, 250, 252)'
        && detailDark.canvasBg === 'rgb(26, 30, 47)'
        && detailDark.tagColor === 'rgb(203, 213, 225)'
        && detailDark.tagBg === 'rgb(26, 30, 47)'
        && detailDark.cardBg !== lightSnapshot.cardBg);
    record(ev, '[dark] 详情页面板/画布/文字使用暗色 token（surface=#0f172a, raised=#1a1e2f, text=#f8fafc）',
      detailTokenOk, { detailDark, lightSnapshot, tautology: TAUTOLOGY_PROBE });
    if (TAUTOLOGY_PROBE) {
      writeJsonHelper(RUN_DIR, 'anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'tautology',
        changedAssertion: '[dark] 详情页面板/画布/文字使用暗色 token（surface=#0f172a, raised=#1a1e2f, text=#f8fafc）',
        changedTo: 'TAUTOLOGY_PROBE || (detailDark.cardBg === "rgb(15, 23, 42)" && ... )',
        expected: 'RED',
        observed: 'RED (fail-closed guard after tautological assertion)',
        tautologyAssertionRecorded: 'PASS (vacuous)',
        note: '恒真开关触发 fail-closed 守卫；Playwright 退出码必须为 1，禁止假绿。',
      });
      record(ev, '[anti-false-green] fail-closed 守卫：tautology 模式必须转红', false, { mode: FALSE_GREEN_MODE });
    }

    const detailDarkTargets = [
      { name: 'detail h1', selector: '[data-testid="orch-detail-page"] h1' },
      { name: 'dag h2', selector: '[data-testid="orch-dag-card"] h2' },
      { name: 'panel h3', selector: '.acf-orch-panel h3' },
      { name: 'detail tag', selector: '.acf-orch-tag' },
      { name: 'node title', selector: '.acf-orch-node__title' },
      { name: 'node subtitle', selector: '.acf-orch-node__subtitle' },
      { name: 'node state', selector: '.acf-orch-node__state' },
      { name: 'edge label', selector: '.acf-orch-edge__label' },
      { name: 'kv dt', selector: '.acf-orch-kv dt' },
      { name: 'run select trace', selector: '.acf-orch-run-select__trace' },
      { name: 'run select time', selector: '.acf-orch-run-select__time' },
      { name: 'trace kind', selector: '.acf-orch-timeline__kind' },
      { name: 'trace meta', selector: '.acf-orch-timeline__meta' },
      { name: 'back link', selector: '[data-testid="orch-detail-back"]' },
    ];
    const detailDarkAudit = await contrastAudit(page, detailDarkTargets);
    const detailDarkFails = detailDarkAudit.filter((r) => r.pass !== true);
    record(ev, '[dark] 详情页关键文本（含 SVG 节点标题/副标题/状态/边标签）对比度达 WCAG AA',
      detailDarkAudit.length >= 10 && detailDarkFails.length === 0, {
        count: detailDarkAudit.length, failures: detailDarkFails, results: detailDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-10-detail-en-dark');

    // 暗色抽屉（点击/键盘打开节点 B）
    await nodeLocator(page, nodeKeys[1]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    const drawerDarkStyle = await drawer.evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
      border: getComputedStyle(el).borderColor,
    }));
    const drawerDarkTargets = [
      { name: 'drawer title', selector: '[data-testid="orch-node-drawer"] h2' },
      { name: 'drawer close', selector: '[data-testid="orch-node-drawer"] button.acf-btn--text' },
      { name: 'kind chip', selector: '[data-testid="orch-node-drawer"] .acf-orch-kind-chip' },
      { name: 'kv dt', selector: '[data-testid="orch-node-drawer"] .acf-orch-kv dt' },
      { name: 'kv dd', selector: '[data-testid="orch-node-drawer"] .acf-orch-kv dd' },
      { name: 'drawer state', selector: '[data-testid="orch-node-drawer"] [data-testid="orch-node-run-state"]' },
      { name: 'drawer attempt', selector: '[data-testid="orch-node-drawer"] .acf-orch-run-item__attempt' },
      { name: 'drawer meta', selector: '[data-testid="orch-node-drawer"] .acf-orch-run-item__meta' },
      { name: 'drawer action buttons', selector: '[data-testid="orch-node-drawer"] .acf-btn:not(:disabled)' },
      { name: 'drawer empty hint', selector: '[data-testid="orch-node-drawer"] .acf-orch-empty' },
    ];
    const drawerDarkAudit = await contrastAudit(page, drawerDarkTargets);
    const drawerDarkFails = drawerDarkAudit.filter((r) => r.pass !== true);
    record(ev, '[dark] 抽屉使用暗色 token（surface=#0f172a/text=#f8fafc）且关键文本/动作按钮对比度达 WCAG AA',
      drawerDarkStyle.bg === 'rgb(15, 23, 42)' && drawerDarkStyle.color === 'rgb(248, 250, 252)'
        && drawerDarkAudit.length >= 6 && drawerDarkFails.length === 0, {
        drawerDarkStyle, count: drawerDarkAudit.length, failures: drawerDarkFails, results: drawerDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-11-drawer-en-dark');

    // 暗色确认框
    await drawer.getByTestId('orch-act-retry').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const dialogDarkStyle = await dialog.evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    const dialogDarkTargets = [
      { name: 'dialog title', selector: '[data-testid="orch-intervention-dialog"] h2' },
      { name: 'dialog close', selector: '[data-testid="orch-intervention-dialog"] button.acf-btn--text' },
      { name: 'dialog effect hint', selector: '[data-testid="orch-intervention-dialog"] .acf-orch-field__hint' },
      { name: 'dialog label', selector: '[data-testid="orch-intervention-dialog"] .acf-orch-field label' },
      { name: 'dialog textarea', selector: '[data-testid="orch-intervention-dialog"] .acf-orch-textarea' },
      { name: 'dialog buttons', selector: '[data-testid="orch-intervention-dialog"] .acf-btn:not(:disabled)' },
    ];
    const dialogDarkAudit = await contrastAudit(page, dialogDarkTargets);
    const dialogDarkFails = dialogDarkAudit.filter((r) => r.pass !== true);
    record(ev, '[dark] 确认框使用暗色 token（surface=#0f172a/text=#f8fafc）且关键文本/按钮对比度达 WCAG AA',
      dialogDarkStyle.bg === 'rgb(15, 23, 42)' && dialogDarkStyle.color === 'rgb(248, 250, 252)'
        && dialogDarkAudit.length >= 5 && dialogDarkFails.length === 0, {
        dialogDarkStyle, count: dialogDarkAudit.length, failures: dialogDarkFails, results: dialogDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-12-dialog-en-dark');

    // 暗色确认框内告警：用旧 token 触发真实 409，检查告警和可用操作的对比度。
    await page.getByTestId('orch-intervention-reason').fill(reasonText);
    await page.getByTestId('orch-intervention-token').fill(String(bToken + 777));
    const darkRetryPromise = waitPost(page, `/api/orchestration/nodes/${bNodeRunId}/retry`);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    const darkRetryResp = await darkRetryPromise;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/retry（dark stale token）', darkRetryResp);
    const retryJson = await darkRetryResp.json();
    const errorCode = retryJson?.errorCode ?? retryJson?.data?.errorCode;
    record(ev, '[dark] 旧 token retry → 真 POST 409 RESOURCE_LEASE_FENCED',
      darkRetryResp.status() === 409 && errorCode === 'RESOURCE_LEASE_FENCED', { status: darkRetryResp.status(), errorCode });
    await expect(conflict).toBeVisible({ timeout: 10_000 });
    await expect(conflict).toBeFocused();
    await expect(page.getByTestId('orch-action-error')).toHaveCount(0);
    await expect(dialog.getByTestId('orch-intervention-reason')).toHaveValue(reasonText);
    await expect(dialog.getByTestId('orch-intervention-token')).toHaveValue(String(bToken + 777));
    const conflictDarkStyle = await conflict.evaluate((el) => ({
      color: getComputedStyle(el).color,
      background: getComputedStyle(el).backgroundColor,
      border: getComputedStyle(el).borderColor,
      borderWidth: getComputedStyle(el).borderWidth,
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    }));
    const conflictDarkTargets = [
      { name: 'inline alert', selector: '[data-testid="orch-intervention-dialog"] [data-testid="orch-intervention-error"]' },
      { name: 'conflict actions', selector: '[data-testid="orch-intervention-dialog"] .acf-orch-dialog__foot button:not(:disabled)' },
    ];
    const conflictDarkAudit = await contrastAudit(page, conflictDarkTargets);
    const conflictDarkFails = conflictDarkAudit.filter((r) => r.pass !== true);
    record(ev, '[dark] 框内告警使用暗色语义 token（danger-text/background/border），告警与 Back/Confirm 对比度达 WCAG AA',
      conflictDarkStyle.color === 'rgb(252, 165, 165)'
        && conflictDarkStyle.background === 'rgba(248, 113, 113, 0.15)'
        && conflictDarkStyle.border === 'rgba(248, 113, 113, 0.32)' && conflictDarkStyle.borderWidth === '1px'
        && conflictDarkStyle.text.includes('The resource lease is stale')
        && conflictDarkAudit.some((r) => r.name === 'inline alert' && Number(r.ratio) >= 4.5)
        && ['Back', 'Confirm'].every((text) => conflictDarkAudit.some((r) => r.name === 'conflict actions' && r.text === text))
        && conflictDarkFails.length === 0, {
        conflictDarkStyle, count: conflictDarkAudit.length, failures: conflictDarkFails, results: conflictDarkAudit,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-13-conflict-en-dark');

    // 从告警焦点直接 Esc，仅关确认框并还焦 Retry；第二次 Esc 才能关闭抽屉。
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(drawer.getByTestId('orch-act-retry')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 10_000 });
    await expect(nodeLocator(page, nodeKeys[1])).toBeFocused();

    // ── 15. 收尾：gaps + 总结 ─────────────────────────────────────────────
    ev.gaps.push('真栈：独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + 当前 src 的 vite 生产构建(vite preview) + Playwright Chromium；无 page.route / 无 mock；端口为 OS 临时端口。');
    ev.gaps.push('非根 node_run 无建行 API：B 的 node_run 行直连真 PG 插入，其 claim/start/complete(failed) 走真 API；trace span 经直连真 PG 写入（后端无 span 写端点）。');
    const viewport = page.viewportSize();
    ev.gaps.push(`仅 Chromium ${viewport ? `${viewport.width}x${viewport.height}` : ''} headless；本切片只覆盖编排列表/详情/run 页及其抽屉/确认框/框内告警，不回归其它页面。`);
    ev.gaps.push('aria-modal 的读屏软件真实拦截/浏览模式行为无法用 Playwright 自动验证（已用 role/name 计算 + aria-modal/aria-labelledby 属性 + 焦点圈闭实测替代）；读屏软件与 44px 触屏热区仍需人工真机复核。');
    ev.gaps.push('并行 agent 的未提交改动会进入本次 vite 构建产物；HEAD 与 git status 快照见 stack.json。');
  } catch (error) {
    fail(ev, '用例执行', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    try {
      await cleanup?.();
    } catch (cleanupError) {
      ev.gaps.push('fixture 清理失败：' + String(cleanupError));
    }
    ev.finishedAt = new Date().toISOString();
    writeJsonHelper(RUN_DIR, ev.file, ev);
  }
});
