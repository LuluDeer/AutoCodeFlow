/**
 * R16 真浏览器验收（真实 Chromium + route-mock，第 4 级）：两个只能由布局引擎
 * 暴露的缺陷。
 *
 * A. Tooltip：`acf-base.css` 的全站 transition-property 白名单包含 `transform`。
 *    antd Tooltip 的 `ant-zoom-big-fast` 动画结束后，rc-trigger 的二次测量把提示框
 *    钉到视口外：hover /tasks 行内「删除」按钮后实测 `inset: 80331.2px auto auto
 *    30801.1px`，documentElement.scrollWidth 从 1280 涨到 80375；reduced-motion 下
 *    正常（456px 处）。JSDOM 不做布局/过渡，单测看不见。
 *
 * B. TaskList 宽表：表格没有 scroll.x，1024 视口下 `<table>` 宽 956px 而
 *    `.ant-table-container` 只有 762px，`.ant-table-content` overflow-x=visible；
 *    右固定操作列 sticky 在 844..1004，直接盖住「上次执行/下次执行/启用」三列，
 *    主内容区被迫 scrollWidth 977 > clientWidth 804。
 *
 * R17 task-68 追加：A3 固化 users 表 fixed-end 5px 缝隙的列宽修复；末尾 describe
 * 把 R16 临时脚本测得的 1280/375 数字固化为断言（无页面级横滚 / 名称列 ≥196 /
 * 375 辅助列不在 DOM / doc 宽度等于视口）。
 *
 * 前置：真实 dev server（PLAYWRIGHT_BASE_URL）或 scripts/playwright.ux-stub.config.ts
 * 的 build+preview（route-mock 离线夹具，不连后端）。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [JSON.stringify({ state: { token: 'r16-token', refreshToken: 'r16-refresh', user: USER }, version: 0 })],
  );
  await page.route('**/api/**', apiHandler);
}

test.describe('R16 真浏览器缺陷验收', () => {
  test('A · hover 行内删除按钮后 Tooltip 仍在视口内且贴着按钮', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto('/tasks');
    const btn = page.locator('button[aria-label="删除"]').first();
    await expect(btn).toBeVisible({ timeout: 15_000 });
    await btn.hover();
    // ant-zoom-big-fast 约 200ms；等它结束后的 rc-trigger 二次测量。
    await page.waitForTimeout(1_200);

    const m = await page.evaluate(() => {
      const trigger = document.querySelector('button[aria-label="删除"]') as HTMLElement;
      const tips = [...document.querySelectorAll('.ant-tooltip')].filter((el) => {
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.5;
      });
      const tip = tips[tips.length - 1] as HTMLElement | undefined;
      const br = trigger.getBoundingClientRect();
      const tr = tip?.getBoundingClientRect();
      return {
        tip: tr
          ? { x: Math.round(tr.x), y: Math.round(tr.y), w: Math.round(tr.width), h: Math.round(tr.height), right: Math.round(tr.right), bottom: Math.round(tr.bottom) }
          : null,
        btn: { x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height), right: Math.round(br.right), bottom: Math.round(br.bottom) },
        vw: innerWidth,
        vh: innerHeight,
        docScrollWidth: document.documentElement.scrollWidth,
      };
    });
    test.info().annotations.push({ type: 'R16-A-measured', description: JSON.stringify(m) });

    expect(m.tip, 'hover 后应存在可见 Tooltip').not.toBeNull();
    expect(m.tip!.x, `tooltip.x=${m.tip!.x} 必须在视口内（docScrollWidth=${m.docScrollWidth}）`).toBeGreaterThanOrEqual(0);
    expect(m.tip!.y, `tooltip.y=${m.tip!.y} 必须在视口内`).toBeGreaterThanOrEqual(0);
    expect(m.tip!.right, `tooltip.right=${m.tip!.right} 不得超过 vw=${m.vw}`).toBeLessThanOrEqual(m.vw + 1);
    expect(m.tip!.bottom, `tooltip.bottom=${m.tip!.bottom} 不得超过 vh=${m.vh}`).toBeLessThanOrEqual(m.vh + 1);
    // 提示框应贴着按钮：水平中心差 <40px、垂直间隙 <80px。
    expect(Math.abs(m.tip!.x + m.tip!.w / 2 - (m.btn.x + m.btn.w / 2))).toBeLessThan(40);
    expect(m.tip!.y).toBeGreaterThanOrEqual(m.btn.bottom - 2);
    expect(m.tip!.y - m.btn.bottom).toBeLessThan(80);
    // 被钉到 80331px 时会把 document 撑宽到 80375。
    expect(m.docScrollWidth, `document.scrollWidth=${m.docScrollWidth} 不得被 Tooltip 撑破`).toBeLessThanOrEqual(m.vw + 1);
  });

  test('B · 1024 视口任务表内部横滚，操作列不遮挡「启用」列', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await prepare(page);
    await page.goto('/tasks');
    await expect(page.locator('.ant-table')).toBeVisible({ timeout: 15_000 });
    // 等数据行渲染：行未落地前表格只有表头，宽度不代表真实布局。
    // AntD 5 在 tbody 首行插入隐藏的 ant-table-measure-row（aria-hidden），
    // 故必须选 .ant-table-row 而非任意 tr，否则会一直命中隐藏的测量行。
    await expect(page.locator('.ant-table-tbody .ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);

    const m = await page.evaluate(() => {
      const content = document.querySelector('.ant-table-content') as HTMLElement;
      const container = document.querySelector('.ant-table-container') as HTMLElement;
      const main = document.querySelector('main') as HTMLElement;
      const header = (text: string) =>
        [...content.querySelectorAll('thead th')].find((th) => (th.textContent || '').trim() === text) as HTMLElement;
      const rectOf = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width) };
      };
      const overflowX = getComputedStyle(content).overflowX;
      const contentBox = { sw: content.scrollWidth, cw: content.clientWidth };
      // Linux CI 是经典滚动条（约 10px），macOS 本地是 overlay（0px）。固定列贴的是
      // **可滚动内容区的右缘**，不是含竖滚动条槽的容器边框；两者要分开量，否则
      // 同一份构建在 CI 上恒差一个滚动条宽度（R17 的 5px 旧账也是这么混出来的）。
      const scrollbarX = content.offsetWidth - content.clientWidth;
      const clientRight = Math.round((content.getBoundingClientRect().right - scrollbarX) * 10) / 10;
      // 尝试滚到最右：overflow=visible 时 scrollLeft 不会变化。
      content.scrollLeft = content.scrollWidth;
      const maxScrollLeft = content.scrollLeft;
      const toggleTh = header('启用');
      const actionTh = header('操作');
      const result = {
        overflowX,
        content: contentBox,
        maxScrollLeft,
        scrollbarX,
        clientRight,
        main: { sw: main.scrollWidth, cw: main.clientWidth, overflowX: getComputedStyle(main).overflowX },
        container: rectOf(container),
        toggle: rectOf(toggleTh),
        action: rectOf(actionTh),
      };
      content.scrollLeft = 0;
      return result;
    });
    test.info().annotations.push({ type: 'R16-B-measured', description: JSON.stringify(m) });

    // S3（R8）之后 1024 走紧凑五列，表格可能已经放得下（无内部横滚）。
    // 判据改为「二选一」而不是强制有横滚：能放下 ⇒ 不得有页面级横滚；
    // 放不下 ⇒ 必须是内部横滚。两条形态都保留操作列贴右缘、不遮挡「启用」的牙。
    if (m.content.sw > m.content.cw + 1) {
      expect(m.overflowX, `ant-table-content overflow-x=${m.overflowX} 必须是可滚动容器`).toMatch(/auto|scroll/);
      expect(m.maxScrollLeft, `scrollLeft 最大只能到 ${m.maxScrollLeft}，说明表格没有内部横滚`).toBeGreaterThan(0);
    } else {
      expect(m.maxScrollLeft, `表格已放得下（sw=${m.content.sw} / cw=${m.content.cw}），不应再有内部横滚`).toBe(0);
    }
    expect(m.main.sw, `主内容区不应被迫横向滚动（${m.main.sw} > ${m.main.cw}）`).toBeLessThanOrEqual(m.main.cw + 1);
    expect(Math.abs(m.action.right - m.clientRight), `操作列右缘 ${m.action.right} 应贴可滚动区右缘 ${m.clientRight}（容器右缘 ${m.container.right}，竖滚动条 ${m.scrollbarX}px）`).toBeLessThanOrEqual(1);
    // 滚到最右后，「启用」列必须完全在固定操作列左侧，不能被遮住。
    expect(m.toggle.right, `「启用」右缘 ${m.toggle.right} 不得越过操作列左缘 ${m.action.x}`).toBeLessThanOrEqual(m.action.x + 1);
  });

  test('A2 · 375 移动卡片删除按钮 Tooltip 同样不被钉到视口外', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await prepare(page);
    await page.goto('/tasks');
    const btn = page.locator('button[aria-label="删除"]').first();
    await expect(btn).toBeVisible({ timeout: 15_000 });
    await btn.hover();
    await page.waitForTimeout(1_200);
    const m = await page.evaluate(() => {
      const tip = [...document.querySelectorAll('.ant-tooltip')].find((el) => Number(getComputedStyle(el).opacity) > 0.5) as HTMLElement | undefined;
      const r = tip?.getBoundingClientRect();
      return { box: r ? { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom) } : null, vw: innerWidth, vh: innerHeight };
    });
    expect(m.box).not.toBeNull();
    expect(m.box!.x).toBeGreaterThanOrEqual(0);
    expect(m.box!.y).toBeGreaterThanOrEqual(0);
    expect(m.box!.right).toBeLessThanOrEqual(m.vw + 1);
    expect(m.box!.bottom).toBeLessThanOrEqual(m.vh + 1);
  });

  test('A3 · users 表滚到最右时 fixed-end 与容器右缘差 ≤1px（R17 列宽修复）', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await prepare(page);
    await page.goto('/users');
    await expect(page.locator('.ant-table-tbody .ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const content = document.querySelector('.ant-table-content') as HTMLElement;
      const container = document.querySelector('.ant-table-container') as HTMLElement;
      content.scrollLeft = content.scrollWidth;
      const maxScrollLeft = content.scrollLeft;
      const fixedCells = [...content.querySelectorAll('td.ant-table-cell-fix-end')] as HTMLElement[];
      const fixed = fixedCells[fixedCells.length - 1];
      const cr = container.getBoundingClientRect();
      const fr = fixed?.getBoundingClientRect();
      // 与 R16-B 同口径：Linux 经典滚动条占 ~10px，固定列对齐的是内容 client 区右缘。
      const scrollbarX = content.offsetWidth - content.clientWidth;
      const clientRight = Math.round((cr.right - scrollbarX) * 10) / 10;
      return {
        scrollWidth: content.scrollWidth,
        clientWidth: content.clientWidth,
        maxScrollLeft,
        containerRight: Math.round(cr.right * 10) / 10,
        scrollbarX,
        clientRight,
        fixedRight: fr ? Math.round(fr.right * 10) / 10 : null,
        gap: fr ? Math.round((clientRight - fr.right) * 10) / 10 : null,
      };
    });
    test.info().annotations.push({ type: 'R17-A3-measured', description: JSON.stringify(m) });
    // 与 R16-B 同口径：紧凑列在 1024 下可能已放得下。放不下时必须能内部横滚；
    // 放得下时不要求横滚（但 fixed-end 贴容器右缘 ≤1px 的判据在两种形态都成立）。
    if (m.scrollWidth > m.clientWidth + 1) {
      expect(m.maxScrollLeft, 'users 表应可内部横滚').toBeGreaterThan(0);
    } else {
      expect(m.maxScrollLeft, `users 表已放得下（sw=${m.scrollWidth} / cw=${m.clientWidth}），不应再有内部横滚`).toBe(0);
    }
    expect(m.fixedRight).not.toBeNull();
    // R17 实测：修复前操作列 Space 245px > 列宽 240px，内容溢出使 scrollWidth
    // 1065 > table width 1060，最右时 fixed-end 右缘比**可滚动区**右缘少 5px。
    expect(Math.abs(m.gap!), `fixed-end 与可滚动区右缘差 ${m.gap}px（容器 ${m.containerRight} / 可滚动区 ${m.clientRight} / 固定列 ${m.fixedRight}，竖滚动条 ${m.scrollbarX}px）`).toBeLessThanOrEqual(1);
  });
});

test.describe('R16 布局数字固化（R17 task-68：1280/375）', () => {
  test('1280 · 无页面级横滚，任务名称列 ≥196px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto('/tasks');
    await expect(page.locator('.ant-table-tbody .ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const content = document.querySelector('.ant-table-content') as HTMLElement;
      const table = content.querySelector('table') as HTMLTableElement;
      const main = document.querySelector('main') as HTMLElement;
      const ths = [...content.querySelectorAll('thead th')] as HTMLElement[];
      const nameTh = ths[1]; // 0 = 勾选列，1 = 名称列（缺省六列顺序）
      const nr = nameTh.getBoundingClientRect();
      return {
        vw: innerWidth,
        docSW: document.documentElement.scrollWidth,
        docCW: document.documentElement.clientWidth,
        mainSW: main.scrollWidth,
        mainCW: main.clientWidth,
        contentSW: content.scrollWidth,
        contentCW: content.clientWidth,
        tableWidth: Math.round(table.getBoundingClientRect().width),
        nameWidth: Math.round(nr.width),
        nameText: (nameTh.textContent ?? '').trim(),
      };
    });
    test.info().annotations.push({ type: 'R17-D-1280-measured', description: JSON.stringify(m) });
    expect(m.docSW, `document.scrollWidth=${m.docSW} 不得大于视口 ${m.vw}`).toBeLessThanOrEqual(m.vw + 1);
    expect(m.mainSW, `主内容区 ${m.mainSW} > ${m.mainCW} 说明有页面级横滚`).toBeLessThanOrEqual(m.mainCW + 1);
    expect(m.contentSW, `1280 下表格不应内部横滚（${m.contentSW} > ${m.contentCW}）`).toBeLessThanOrEqual(m.contentCW + 1);
    expect(m.nameWidth, `名称列 ${m.nameWidth}px 低于 196px 下限`).toBeGreaterThanOrEqual(196);
  });

  test('375 · 辅助列不在 DOM，document 宽度等于视口', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await prepare(page);
    await page.goto('/tasks');
    await expect(page.locator('.lpx-card-stack')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const aux = ['触发方式', '优先级', '调度', '运行时'];
      const columnTexts = [...document.querySelectorAll('thead th, .ant-table-tbody td')].map((cell) => (cell.textContent ?? '').trim());
      return {
        vw: innerWidth,
        docSW: document.documentElement.scrollWidth,
        bodySW: document.body.scrollWidth,
        tableCount: document.querySelectorAll('.ant-table').length,
        thTexts: [...document.querySelectorAll('thead th')].map((th) => (th.textContent ?? '').trim()),
        auxInDom: aux.filter((label) => columnTexts.some((text) => text.includes(label))),
      };
    });
    test.info().annotations.push({ type: 'R17-D-375-measured', description: JSON.stringify(m) });
    expect(m.docSW, `document.scrollWidth=${m.docSW} 必须等于视口 ${m.vw}`).toBe(m.vw);
    expect(m.bodySW, `body.scrollWidth=${m.bodySW} 不得大于视口 ${m.vw}`).toBeLessThanOrEqual(m.vw + 1);
    expect(m.tableCount, '375 下应渲染移动卡片而非表格').toBe(0);
    expect(m.auxInDom, `辅助列不应出现在 DOM：${m.auxInDom.join(' / ')}`).toEqual([]);
  });
});
