/**
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 生产构建产物，CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * 手工执行：cd apps/admin-web && npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 * 反假绿（必须 RED，exit 1）：
 *   ACF_R15_FALSE_GREEN=tautology npx playwright test --config=playwright.r15-orchestration-a11y.config.ts
 */
import { expect, test } from '@playwright/test';
import {
  type Json,
  fail,
  mark,
  noteApi,
  noteClick,
  record,
  shot as shotHelper,
  writeJson as writeJsonHelper,
} from './r13-evidence.helper';
import {
  RUN_DIR,
  RUN_TAG,
  activeDesc,
  activeInfo,
  buttonAudit,
  cjkAudit,
  createEvidence,
  dbCount,
  dbQuery,
  focusRingAudit,
  runUrlFor,
  stack,
  tabUntil,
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
 * R15-A · en 语言 + 键盘/焦点闭环（L4：真 Chromium + 真 admin-api dist + 独立真 PG/Redis）。
 *
 * 覆盖：真点击语言按钮切 en（含 toast 与 document.title）、列表/详情/run 页英文与无
 * CJK 泄漏；Tab+Enter 开详情、SVG 节点焦点环实测、抽屉/确认框焦点圈闭、Esc 分层关闭
 * 与焦点归还、409 框内告警自动聚焦 → Tab 可编辑保留的输入 → Esc 分层退出、按钮可访问名与
 * WCAG 2.5.3 Label in Name。暗色与对比度见 r15-orchestration-a11y-dark.spec.ts。
 */
test('R15-A 编排页 en 语言 + 键盘焦点闭环（真浏览器）', async ({ page, request }, testInfo) => {
  const ev = createEvidence('evidence-a11y-en-keyboard.json', testInfo.title);
  ev.url = stack!.webUrl;
  page.setDefaultTimeout(20_000);

  let cleanup: (() => Promise<void>) | undefined;
  let retryPosts = 0;
  const cjkRe = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

  try {
    const scenario: R15Scenario = await createR15Scenario(request, ev, (fn) => {
      cleanup = fn;
    });
    const { graphId, runId, nodeKeys, spanId, bToken, bNodeRunId, reasonText, graphName } = scenario;

    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      try {
        const path = new URL(req.url()).pathname;
        if (path === '/api/orchestration/nodes/' + bNodeRunId + '/retry') retryPosts += 1;
      } catch {
        /* ignore */
      }
    });

    await loginZhAndSwitchToEn(page, ev, scenario);

    mark('phase 4: keyboard open detail');
    const openGraphTab = await tabUntil(
      page,
      (info) => info.testid === 'orch-graph-open' && info.text.includes(graphName),
      160,
    );
    record(ev, '[keyboard] Tab 可达列表图入口按钮并 Enter 打开图详情',
      openGraphTab.found, {
        tabs: openGraphTab.tabs,
        active: openGraphTab.info,
        trail: openGraphTab.trail,
      });
    if (!openGraphTab.found) throw new Error(`Tab 未到达图入口按钮：${JSON.stringify(openGraphTab.info)}`);
    noteClick(ev, 'keyboard Enter on orch-graph-open', { graphName });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/orchestration-graphs/${graphId}(?:[?#]|$)`), { timeout: 15_000 });
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(2, { timeout: 25_000 });
    await expect(page.getByTestId('orch-edge')).toHaveCount(1, { timeout: 25_000 });
    record(ev, '[keyboard] 键盘进入详情页并渲染 2 节点 1 边',
      (await page.getByTestId('orch-node').count()) === 2 && (await page.getByTestId('orch-edge').count()) === 1, {
        url: page.url(),
      });

    // ── 5. en 详情页断言 + CJK 扫描 + 浅色基线快照 ────────────────────────
    mark('phase 5: en detail assertions');
    await expect(page.getByTestId('orch-run-node')).toHaveCount(2, { timeout: 25_000 });
    // 真 API 的 startRun / claim / start / complete 会写入 graph.start / node.start / node.end 等真实 span，
    // 因此时间线不止 1 条；只断言本切片直连 PG 插入的已知 span 存在且可读。
    await expect(
      page.getByTestId('orch-trace-span').filter({ hasText: spanId }),
    ).toHaveCount(1, { timeout: 25_000 });
    const detailEn = await page.evaluate(() => {
      const text = (sel: string) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const attr = (sel: string, name: string) => document.querySelector(sel)?.getAttribute(name) ?? '';
      return {
        back: text('[data-testid="orch-detail-back"]'),
        h1: text('[data-testid="orch-detail-page"] h1'),
        dagTitle: text('[data-testid="orch-dag-card"] h2'),
        runsTitle: text('[data-testid="orch-run-list"] h3'),
        traceTitle: text('[data-testid="orch-trace-panel"] h3'),
        nodeRunsTitle: text('[data-testid="orch-run-nodes"] h3'),
        sideAria: attr('aside.acf-orch-side', 'aria-label'),
        dagAria: attr('[data-testid="orch-dag"] svg', 'aria-label'),
        nodeAria: Array.from(document.querySelectorAll('[data-testid="orch-node"]')).map((el) => el.getAttribute('aria-label') ?? ''),
        nodeTitles: Array.from(document.querySelectorAll('.acf-orch-node__title')).map((el) => el.textContent ?? ''),
        nodeSubtitles: Array.from(document.querySelectorAll('.acf-orch-node__subtitle')).map((el) => el.textContent ?? ''),
        runStates: Array.from(document.querySelectorAll('[data-testid="orch-run-node"]')).map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
        spanTexts: Array.from(document.querySelectorAll('[data-testid="orch-trace-span"]')).map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
        edgeLabel: text('[data-testid="orch-edge-label"]'),
        tags: Array.from(document.querySelectorAll('.acf-orch-tag')).map((el) => el.textContent ?? ''),
      };
    });
    record(ev, '[en] 详情页关键标签/aria-label 为英文（图定义/运行实例/Trace/节点类型/状态/Trace span）',
      detailEn.back === 'Back to list'
        && detailEn.h1 === graphName
        && detailEn.dagTitle === 'Graph definition'
        && detailEn.runsTitle === 'Run instances'
        && detailEn.traceTitle === 'Trace timeline'
        && detailEn.nodeRunsTitle === 'Node runs'
        && detailEn.sideAria === 'Run instances'
        && detailEn.dagAria === 'Graph definition'
        && detailEn.nodeAria.length === 2
        && detailEn.nodeAria[0].includes('Node details:')
        && detailEn.nodeAria[0].includes('(Script)')
        && detailEn.nodeAria[1].includes('(Employee node)')
        && detailEn.nodeSubtitles.includes('Script')
        && detailEn.nodeSubtitles.includes('Employee node')
        && detailEn.nodeTitles.includes(nodeKeys[0]) && detailEn.nodeTitles.includes(nodeKeys[1])
        && detailEn.runStates.some((t) => t.includes('Created'))
        && detailEn.runStates.some((t) => t.includes('Failed'))
        && detailEn.spanTexts.some((t) => t.includes('Node start') && t.includes(spanId))
        && detailEn.edgeLabel.includes(`r15-edge-${RUN_TAG}`), detailEn);
    const detailCjk = await cjkAudit(page);
    record(ev, '[en] 详情页可见文案与 aria-label/title/placeholder 无 CJK 泄漏（含 document.title）',
      detailCjk.leakCount === 0 && detailCjk.htmlLang === 'en'
        && !cjkRe.test(String(detailCjk.title ?? '')), detailCjk);
    await shotHelper(RUN_DIR, page, ev, 'r15-02-detail-en-light');

    const lightSnapshot = await page.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel) as Element);
      return {
        dataTheme: document.documentElement.getAttribute('data-theme'),
        cardBg: cs('[data-testid="orch-dag-card"]').backgroundColor,
        cardColor: cs('[data-testid="orch-dag-card"] h2').color,
        h1Color: cs('[data-testid="orch-detail-page"] h1').color,
      };
    });
    writeJsonHelper(RUN_DIR, 'light-snapshot.json', lightSnapshot);

    // ── 6. 键盘打开 B 节点抽屉 + 焦点环 + Tab 圈闭 ─────────────────────────
    mark('phase 6: keyboard open node drawer + focus trap');
    await page.locator('body').focus().catch(() => undefined);
    const nodeTab = await tabUntil(
      page,
      (info) => info.testid === 'orch-node' && info.nodeKey === nodeKeys[1],
      220,
    );
    record(ev, '[keyboard] Tab 可达 SVG 节点 B（employee_node）',
      nodeTab.found, { tabs: nodeTab.tabs, active: nodeTab.info, trail: nodeTab.trail });
    if (!nodeTab.found) throw new Error(`Tab 未到达节点 B：${JSON.stringify(nodeTab.info)}`);
    const nodeFocusRing = await focusRingAudit(page);
    record(ev, '[keyboard] SVG 节点 :focus-visible 焦点环真实绘制（stroke≥2px 且对节点底色 ≥3:1）',
      nodeFocusRing.ok === true && nodeFocusRing.focusVisible === true
        && Number(nodeFocusRing.strokeWidth) >= 2 && Number(nodeFocusRing.ratio) >= 3, nodeFocusRing);

    noteClick(ev, 'keyboard Enter on node B（打开节点抽屉）', { nodeKey: nodeKeys[1] });
    await page.keyboard.press('Enter');
    const drawer = page.getByTestId('orch-node-drawer');
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    const drawerA11y = await drawer.evaluate((el) => {
      const labelId = el.getAttribute('aria-labelledby') ?? '';
      return {
        role: el.getAttribute('role') ?? '',
        ariaModal: el.getAttribute('aria-modal') ?? '',
        tabIndex: el.getAttribute('tabindex') ?? '',
        labelId,
        titleText: document.getElementById(labelId)?.textContent ?? '',
      };
    });
    record(ev, '[keyboard] 抽屉 role=dialog + aria-modal=true + aria-labelledby 指向可见标题（Playwright role/name 计算）',
      drawerA11y.role === 'dialog' && drawerA11y.ariaModal === 'true'
        && drawerA11y.tabIndex === '-1' && drawerA11y.titleText === 'Node details'
        && (await page.getByRole('dialog', { name: 'Node details' }).count()) === 1, drawerA11y);

    const drawerFocus = await activeInfo(page);
    record(ev, '[keyboard] 打开抽屉后焦点进入抽屉面板本体（读屏先播标题）',
      drawerFocus.testid === 'orch-node-drawer' && drawerFocus.role === 'dialog', drawerFocus);

    const drawerFocusables = await drawer.evaluate((root) => {
      const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(root.querySelectorAll(sel)).map((el) => ({
        testid: el.getAttribute('data-testid') ?? '',
        aria: el.getAttribute('aria-label') ?? '',
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
        tag: el.tagName,
      }));
    });
    const drawerSeq: Json[] = [];
    let drawerOutside = 0;
    for (let i = 1; i <= drawerFocusables.length + 1; i += 1) {
      await page.keyboard.press('Tab');
      const info = await activeInfo(page);
      const inside = await drawer.evaluate((root) => !!root.contains(document.activeElement));
      if (!inside) drawerOutside += 1;
      drawerSeq.push({ tab: i, ...info, inside });
    }
    const drawerFirst = drawerFocusables[0];
    const drawerLast = drawerFocusables[drawerFocusables.length - 1];
    const firstDesc = `${drawerFirst?.testid}|${drawerFirst?.aria}|${drawerFirst?.text}`;
    const lastDesc = `${drawerLast?.testid}|${drawerLast?.aria}|${drawerLast?.text}`;
    const afterForwardWrap = await activeInfo(page);
    await page.keyboard.press('Shift+Tab');
    const afterReverseWrap = await activeInfo(page);
    record(ev, '[keyboard] 抽屉内 Tab 焦点圈闭：正向 N+1 次从末项回绕到首项、Shift+Tab 从首项回绕到末项、全程不外泄',
      drawerFocusables.length >= 4 && drawerOutside === 0
        && activeDesc(afterForwardWrap) === firstDesc
        && activeDesc(afterReverseWrap) === lastDesc, {
        focusables: drawerFocusables,
        sequence: drawerSeq,
        outsideCount: drawerOutside,
        expectedFirst: firstDesc,
        expectedLast: lastDesc,
        afterForwardWrap,
        afterReverseWrap,
      });

    // ── 7. en 抽屉断言 + CJK 扫描 + 截图 ──────────────────────────────────
    mark('phase 7: en drawer assertions');
    const drawerEn = await drawer.evaluate((el) => {
      const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const attr = (sel: string, name: string) => el.querySelector(sel)?.getAttribute(name) ?? '';
      const dts = Array.from(el.querySelectorAll('.acf-orch-kv dt')).map((n) => n.textContent ?? '');
      const actions = Array.from(el.querySelectorAll('[data-testid^="orch-act-"]')).map((n) => ({
        testid: n.getAttribute('data-testid') ?? '',
        text: (n.textContent ?? '').trim(),
        aria: n.getAttribute('aria-label') ?? '',
      }));
      return {
        title: text('h2'),
        closeAria: attr('button.acf-btn--text', 'aria-label'),
        chip: text('[data-testid="orch-node-kind"]'),
        dts,
        state: text('[data-testid="orch-node-run-state"]'),
        attempt: text('.acf-orch-run-item__attempt'),
        actions,
        interventionAria: attr('[data-testid="orch-intervention-actions"]', 'aria-label'),
        hint: text('.acf-orch-takeover__hint'),
      };
    });
    const expectedActionLabels: Record<string, string> = {
      'orch-act-retry': 'Retry',
      'orch-act-reassign': 'Reassign',
      'orch-act-takeover': 'Take over',
      'orch-act-resume': 'Resume',
    };
    record(ev, '[en] 节点抽屉文案/aria-label 为英文（标题/字段/状态/动作矩阵/组名）',
      drawerEn.title === 'Node details'
        && drawerEn.closeAria === 'Close dialog'
        && drawerEn.chip.includes('employee_node')
        && JSON.stringify(drawerEn.dts) === JSON.stringify(['Node ID', 'Node key', 'Type', 'Join policy', 'Max attempts', 'SLA duration'])
        && drawerEn.state === 'Failed'
        && drawerEn.attempt === 'Attempt 1'
        && drawerEn.actions.length === 4
        && drawerEn.actions.every((a) => expectedActionLabels[a.testid] === a.text)
        && drawerEn.interventionAria === 'Manual intervention', drawerEn);

    const drawerCjk = await cjkAudit(page);
    record(ev, '[en] 节点抽屉打开时页面可见文案与 aria-label 无 CJK 泄漏',
      drawerCjk.leakCount === 0 && drawerCjk.htmlLang === 'en'
        && !cjkRe.test(String(drawerCjk.title ?? '')), drawerCjk);
    await shotHelper(RUN_DIR, page, ev, 'r15-03-drawer-en-light');

    // 按钮可访问名 + WCAG 2.5.3 Label in Name（en 严格：所有动作按钮）
    const drawerButtons = await buttonAudit(page, '[data-testid="orch-node-drawer"]');
    const actionButtons = (drawerButtons.buttons as Json[]).filter((b) => String(b.testid).startsWith('orch-act-'));
    const labelViolations = actionButtons.filter((b) => b.labelInName !== true);
    record(ev, '[keyboard] 抽屉内按钮均有可访问名，动作按钮满足 WCAG 2.5.3 Label in Name（en 严格）',
      (drawerButtons.count as number) >= 5
        && (drawerButtons.buttons as Json[]).every((b) => b.hasName === true)
        && actionButtons.length === 4 && labelViolations.length === 0, {
        ...drawerButtons,
        actionButtons,
        labelViolations,
      });

    // ── 8. 键盘开确认框 + 对话框焦点/ Esc 只关本层 ───────────────────────
    mark('phase 8: keyboard open dialog + Esc closes only dialog');
    const retryTab = await tabUntil(page, (info) => info.testid === 'orch-act-retry', 20);
    record(ev, '[keyboard] 抽屉内 Tab 可达 Retry 动作按钮', retryTab.found, {
      tabs: retryTab.tabs, active: retryTab.info, trail: retryTab.trail,
    });
    if (!retryTab.found) throw new Error(`Tab 未到达 Retry 按钮：${JSON.stringify(retryTab.info)}`);
    const retryFocusRing = await focusRingAudit(page);
    record(ev, '[keyboard] 动作按钮 :focus-visible 焦点环真实绘制（outline≥2px solid 且对比度 ≥3:1）',
      retryFocusRing.ok === true && retryFocusRing.focusVisible === true
        && Number(retryFocusRing.outlineWidth) >= 2 && Number(retryFocusRing.ratio) >= 3, retryFocusRing);

    noteClick(ev, 'keyboard Enter on orch-act-retry（打开确认框）');
    await page.keyboard.press('Enter');
    const dialog = page.getByTestId('orch-intervention-dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const dialogA11y = await dialog.evaluate((el) => {
      const labelId = el.getAttribute('aria-labelledby') ?? '';
      return {
        role: el.getAttribute('role') ?? '',
        ariaModal: el.getAttribute('aria-modal') ?? '',
        titleText: document.getElementById(labelId)?.textContent ?? '',
      };
    });
    const dialogFocus = await activeInfo(page);
    record(ev, '[keyboard] 确认框 role=dialog + aria-modal=true + 标题可访问名；默认焦点进入理由输入框',
      dialogA11y.role === 'dialog' && dialogA11y.ariaModal === 'true'
        && dialogA11y.titleText === 'Confirm manual intervention'
        && (await page.getByRole('dialog', { name: 'Confirm manual intervention' }).count()) === 1
        && dialogFocus.testid === 'orch-intervention-reason', { dialogA11y, dialogFocus });

    const dialogEn = await dialog.evaluate((el) => {
      const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const attr = (sel: string, name: string) => el.querySelector(sel)?.getAttribute(name) ?? '';
      return {
        title: text('h2'),
        closeAria: attr('button.acf-btn--text', 'aria-label'),
        effect: text('[data-testid="orch-intervention-effect"]'),
        reasonLabel: text('label[for="orch-intervention-reason"]'),
        reasonPlaceholder: attr('[data-testid="orch-intervention-reason"]', 'placeholder'),
        reasonRequired: text('[data-testid="orch-intervention-reason-required"]'),
        tokenLabel: text('label[for="orch-intervention-token"]'),
        cancel: Array.from(el.querySelectorAll('.acf-orch-dialog__foot button')).map((b) => (b.textContent ?? '').trim())[0] ?? '',
        confirm: Array.from(el.querySelectorAll('.acf-orch-dialog__foot button')).map((b) => (b.textContent ?? '').trim())[1] ?? '',
        confirmDisabled: (el.querySelector('.acf-orch-dialog__foot button.acf-btn--primary') as HTMLButtonElement | null)?.disabled ?? null,
      };
    });
    record(ev, '[en] 确认框文案/aria-label/占位符为英文，未填理由时 Confirm 禁用',
      dialogEn.title === 'Confirm manual intervention'
        && dialogEn.closeAria === 'Close dialog'
        && dialogEn.effect.includes('Starts a new attempt and rotates the fencing token')
        && dialogEn.reasonLabel === 'Reason (required, kept for audit)'
        && dialogEn.reasonPlaceholder === 'Explain why this intervention is needed'
        && dialogEn.reasonRequired === 'Please enter a reason'
        && dialogEn.tokenLabel === 'Fencing token of the previous holder'
        && dialogEn.cancel === 'Back' && dialogEn.confirm === 'Confirm'
        && dialogEn.confirmDisabled === true, dialogEn);

    const dialogCjk = await cjkAudit(page);
    record(ev, '[en] 确认框打开时页面可见文案与 aria-label 无 CJK 泄漏',
      dialogCjk.leakCount === 0 && dialogCjk.htmlLang === 'en'
        && !cjkRe.test(String(dialogCjk.title ?? '')), dialogCjk);
    await shotHelper(RUN_DIR, page, ev, 'r15-04-dialog-en-light');

    const dialogFocusables = await dialog.evaluate((root) => {
      const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(root.querySelectorAll(sel)).map((el) => ({
        testid: el.getAttribute('data-testid') ?? '',
        aria: el.getAttribute('aria-label') ?? '',
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
        tag: el.tagName,
      }));
    });
    const dialogSeq: Json[] = [];
    let dialogOutside = 0;
    for (let i = 1; i <= dialogFocusables.length; i += 1) {
      await page.keyboard.press('Tab');
      const info = await activeInfo(page);
      const inside = await dialog.evaluate((root) => !!root.contains(document.activeElement));
      if (!inside) dialogOutside += 1;
      dialogSeq.push({ tab: i, ...info, inside });
    }
    const dialogFirst = dialogFocusables[0];
    const dialogLast = dialogFocusables[dialogFocusables.length - 1];
    const dFirstDesc = `${dialogFirst?.testid}|${dialogFirst?.aria}|${dialogFirst?.text}`;
    const dLastDesc = `${dialogLast?.testid}|${dialogLast?.aria}|${dialogLast?.text}`;
    const dialogAfterCycle = await activeInfo(page);
    const dialogSeqDescs = dialogSeq.map(
      (s) => `${String(s.testid ?? '')}|${String(s.ariaLabel ?? '')}|${String(s.text ?? '')}`,
    );
    const wrappedForward = dialogSeqDescs.some(
      (desc, index) => index > 0 && dialogSeqDescs[index - 1] === dLastDesc && desc === dFirstDesc,
    );
    record(ev, '[keyboard] 确认框内 Tab 焦点圈闭（末项→首项，全程不泄漏到背景抽屉/页面）',
      dialogFocusables.length >= 4 && dialogOutside === 0
        && wrappedForward
        && activeDesc(dialogAfterCycle) === activeDesc(dialogFocus), {
        focusables: dialogFocusables,
        sequence: dialogSeq,
        outsideCount: dialogOutside,
        expectedFirst: dFirstDesc,
        expectedLast: dLastDesc,
        wrappedForward,
        afterCycle: dialogAfterCycle,
        startFocus: dialogFocus,
      });
    // 当前焦点回到起点 textarea：Shift+Tab 先到首项 Close dialog，再 Shift+Tab 由焦点圈闭回绕到末项 Back
    await page.keyboard.press('Shift+Tab');
    const dialogAtFirst = await activeInfo(page);
    await page.keyboard.press('Shift+Tab');
    const dialogReverse = await activeInfo(page);
    record(ev, '[keyboard] 确认框内 Shift+Tab 从首项回绕到末项',
      activeDesc(dialogAtFirst) === dFirstDesc && activeDesc(dialogReverse) === dLastDesc, {
        atFirst: dialogAtFirst,
        active: dialogReverse,
        expectedFirst: dFirstDesc,
        expectedLast: dLastDesc,
      });

    noteClick(ev, 'keyboard Escape（只关确认框，不关抽屉）');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(drawer).toBeVisible();
    const afterDialogEsc = await activeInfo(page);
    record(ev, '[keyboard] Esc 只关确认框：抽屉保留、未发 POST、焦点回到触发动作按钮 Retry',
      (await drawer.isVisible())
        && (await page.getByTestId('orch-intervention-dialog').count()) === 0
        && retryPosts === 0
        && afterDialogEsc.testid === 'orch-act-retry', {
        afterDialogEsc, retryPosts, drawerVisible: await drawer.isVisible(),
      });

    // ── 9. 再 Esc 关抽屉并把焦点归还触发节点 ─────────────────────────────
    mark('phase 9: second Esc closes drawer and restores node focus');
    noteClick(ev, 'keyboard Escape（关抽屉，焦点归还触发节点）');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 10_000 });
    const afterDrawerEsc = await activeInfo(page);
    record(ev, '[keyboard] 再 Esc 关抽屉并把焦点归还触发 SVG 节点 B',
      afterDrawerEsc.testid === 'orch-node' && afterDrawerEsc.nodeKey === nodeKeys[1], {
        afterDrawerEsc, expectedNodeKey: nodeKeys[1],
      });

    // ── 10. 409 → 确认框内聚焦告警 → Tab 回到可编辑表单 → Esc 分层关闭 ──
    mark('phase 10: inline conflict alert + keyboard recovery');
    noteClick(ev, 'keyboard Enter on node B（重新打开抽屉）', { nodeKey: nodeKeys[1] });
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    const retryTab2 = await tabUntil(page, (info) => info.testid === 'orch-act-retry', 20);
    if (!retryTab2.found) throw new Error(`Tab 未到达 Retry 按钮（第二次）：${JSON.stringify(retryTab2.info)}`);
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('orch-intervention-reason')).toBeFocused({ timeout: 10_000 });
    noteClick(ev, 'keyboard type reason（英文）');
    await page.keyboard.type(reasonText);
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('orch-intervention-token')).toBeFocused({ timeout: 10_000 });
    noteClick(ev, 'keyboard type stale fencing token');
    await page.keyboard.type(String(bToken + 777));
    await page.keyboard.press('Tab'); // Back
    await page.keyboard.press('Tab'); // Confirm
    const retryPromise = waitPost(page, `/api/orchestration/nodes/${bNodeRunId}/retry`);
    noteClick(ev, 'keyboard Enter on Confirm（旧 token retry）');
    await page.keyboard.press('Enter');
    const retryResp = await retryPromise;
    const retryJson = await retryResp.json().catch(() => ({} as Json));
    const retryCode = retryJson?.errorCode ?? retryJson?.data?.errorCode;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/retry（stale token）', retryResp);
    record(ev, '[keyboard] 键盘提交旧 token retry → 真 POST 409 RESOURCE_LEASE_FENCED',
      retryResp.status() === 409 && retryCode === 'RESOURCE_LEASE_FENCED' && retryPosts === 1, {
        status: retryResp.status(), errorCode: retryCode, retryPosts,
      });

    const conflict = dialog.getByTestId('orch-intervention-error');
    await expect(conflict).toBeVisible({ timeout: 10_000 });
    await expect(conflict).toBeFocused();
    await expect(page.getByTestId('orch-action-error')).toHaveCount(0);
    const conflictInfo = await conflict.evaluate((el) => ({
      role: el.getAttribute('role') ?? '',
      tabIndex: el.getAttribute('tabindex') ?? '',
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    }));
    const conflictFocus = await activeInfo(page);
    const conflictRing = await focusRingAudit(page);
    // 告警贴着可滚动正文的上沿，单看 computed outline 并不能发现被 overflow 裁掉的三边。
    const ringRoom = await conflict.evaluate((el) => {
      const body = el.closest('.acf-orch-dialog__body')?.getBoundingClientRect();
      if (!body) return null;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        outward: Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth)),
        clearance: Math.min(rect.left - body.left, body.right - rect.right, rect.top - body.top, body.bottom - rect.bottom),
      };
    });
    record(ev, '[keyboard] 409 告警焦点环未被滚动容器裁切（outline≥2px、对比度≥3:1）',
      conflictRing.testid === 'orch-intervention-error' && conflictRing.ok === true
        && Number(conflictRing.outlineWidth) >= 2 && Number(conflictRing.ratio) >= 3
        && ringRoom !== null && ringRoom.clearance >= ringRoom.outward, { conflictRing, ringRoom });
    const afterRetryRows = await dbQuery<Json>(
      'SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [bNodeRunId],
    );
    const afterRetryInt = await dbCount(
      'SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid', [bNodeRunId],
    );
    record(ev, '[keyboard] 409 后确认框内告警（role=alert/tabindex=-1）自动获得焦点；抽屉仍开；B 仍 failed/attempt 1/0 干预行',
      conflictInfo.role === 'alert' && conflictInfo.tabIndex === '-1'
        && conflictFocus.testid === 'orch-intervention-error'
        && (await drawer.isVisible())
        && afterRetryRows[0]?.state === 'failed' && Number(afterRetryRows[0]?.attempt) === 1
        && afterRetryInt === 0, {
        conflictInfo, conflictFocus, drawerVisible: await drawer.isVisible(),
        afterRetryRows, afterRetryInt,
      });

    const layering = await dialog.evaluate((panel) => {
      const overlay = panel.closest('.acf-orch-overlay');
      const scrim = document.querySelector('.acf-orch-overlay--drawer');
      const hit = (selector: string) => {
        const target = panel.querySelector(selector);
        if (!target) return false;
        const rect = target.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return target.contains(top);
      };
      return {
        dialogZ: overlay ? Number(getComputedStyle(overlay).zIndex) : null,
        scrimZ: scrim ? Number(getComputedStyle(scrim).zIndex) : null,
        alertHit: hit('[data-testid="orch-intervention-error"]'),
        backHit: hit('.acf-orch-dialog__foot button:not(.acf-btn--primary)'),
      };
    });
    record(ev, '[keyboard] 确认框高于抽屉遮罩，告警与 Back 按钮中心均命中自身',
      layering.dialogZ !== null && layering.scrimZ !== null && layering.dialogZ > layering.scrimZ
        && layering.alertHit && layering.backHit, layering);

    const conflictCjk = await cjkAudit(page);
    const conflictEnglishOk = !cjkRe.test(conflictInfo.text)
      && conflictInfo.text.includes('The resource lease is stale (fencing token mismatch or expired); this write was rejected');
    record(ev, '[en] 409 框内告警文案为英文（无服务端中文 message 泄漏）且整页无 CJK',
      conflictEnglishOk && conflictCjk.leakCount === 0
        && !cjkRe.test(String(conflictCjk.title ?? '')), { conflictInfo, conflictCjk });
    await shotHelper(RUN_DIR, page, ev, 'r15-05-conflict-en-light');

    const reason = dialog.getByTestId('orch-intervention-reason');
    const token = dialog.getByTestId('orch-intervention-token');
    await page.keyboard.press('Tab');
    await expect(reason).toBeFocused();
    await expect(reason).toBeEditable();
    await expect(reason).toHaveValue(reasonText);
    await page.keyboard.press('Tab');
    await expect(token).toBeFocused();
    await expect(token).toBeEditable();
    await expect(token).toHaveValue(String(bToken + 777));
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Back', exact: true })).toBeFocused();
    const backRing = await focusRingAudit(page);
    const conflictButtons = await buttonAudit(page, '[data-testid="orch-intervention-dialog"]');
    record(ev, '[keyboard] 告警后按 Tab 依次到保留输入的理由、token、Back（有可访问名 + 可见焦点环）',
      conflictButtons.count === 3 && (conflictButtons.buttons as Json[]).every((b) => b.hasName === true)
        && backRing.ok === true && Number(backRing.outlineWidth) >= 2
        && Number(backRing.ratio) >= 3, { backRing, conflictButtons });

    noteClick(ev, 'keyboard Escape（409 后仅关闭确认框）');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(drawer.getByTestId('orch-act-retry')).toBeFocused();
    record(ev, '[keyboard] Esc 只关确认框并归还焦点到 Retry，未重复提交，抽屉仍开、B 仍 failed/attempt 1',
      retryPosts === 1 && (await drawer.isVisible())
        && (await drawer.getByTestId('orch-node-run-state').first().textContent()) === 'Failed'
        && (await drawer.locator('.acf-orch-run-item__attempt').first().textContent()) === 'Attempt 1', {
        drawerVisible: await drawer.isVisible(), active: await activeInfo(page), retryPosts,
        stateText: await drawer.getByTestId('orch-node-run-state').first().textContent(),
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-06-conflict-closed-en-light');

    noteClick(ev, 'keyboard Escape（确认框关闭后关抽屉）');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 10_000 });
    const afterConflictEsc = await activeInfo(page);
    record(ev, '[keyboard] 409 后第二次 Esc 关抽屉并归还焦点到节点 B',
      afterConflictEsc.testid === 'orch-node' && afterConflictEsc.nodeKey === nodeKeys[1], {
        afterConflictEsc, expectedNodeKey: nodeKeys[1],
      });

    // ── 11. run 页（en）断言 + CJK 扫描 ───────────────────────────────────
    mark('phase 11: en run page');
    ev.url = runUrlFor(runId);
    noteClick(ev, 'goto /orchestration-runs/:id', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-run-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-run-node')).toHaveCount(2, { timeout: 25_000 });
    const runEn = await page.evaluate(() => {
      const text = (sel: string) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const attr = (sel: string, name: string) => document.querySelector(sel)?.getAttribute(name) ?? '';
      return {
        back: text('[data-testid="orch-run-back"]'),
        h1: text('[data-testid="orch-run-page"] h1'),
        runId: text('[data-testid="orch-run-page"] header p'),
        asideAria: attr('aside.acf-orch-side', 'aria-label'),
        runListTitle: text('[data-testid="orch-run-list"] h3'),
        nodeRunsTitle: text('[data-testid="orch-run-nodes"] h3'),
        traceTitle: text('[data-testid="orch-trace-panel"] h3'),
        runState: text('[data-testid="orch-run-item"] .acf-orch-run-select__state'),
        nodeStates: Array.from(document.querySelectorAll('[data-testid="orch-run-node"]')).map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
        spanTexts: Array.from(document.querySelectorAll('[data-testid="orch-trace-span"]')).map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
        emptyHints: Array.from(document.querySelectorAll('.acf-orch-empty')).map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
      };
    });
    record(ev, '[en] run 页关键标签/状态/aria-label 为英文',
      runEn.back === 'Back to list'
        && runEn.h1 === 'Node runs'
        && runEn.runId === runId
        && runEn.asideAria === 'Run instances'
        && runEn.runListTitle === 'Run instances'
        && runEn.nodeRunsTitle === 'Node runs'
        && runEn.traceTitle === 'Trace timeline'
        && ['Created', 'Running', 'Paused'].includes(runEn.runState)
        && runEn.nodeStates.some((t) => t.includes('Created'))
        && runEn.nodeStates.some((t) => t.includes('Failed'))
        && runEn.spanTexts.some((t) => t.includes('Node start') && t.includes(spanId)), runEn);
    const runCjk = await cjkAudit(page);
    record(ev, '[en] run 页可见文案与 aria-label/title/placeholder 无 CJK 泄漏',
      runCjk.leakCount === 0 && runCjk.htmlLang === 'en'
        && !cjkRe.test(String(runCjk.title ?? '')), runCjk);
    await shotHelper(RUN_DIR, page, ev, 'r15-07-run-en-light');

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
