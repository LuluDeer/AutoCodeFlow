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
    await expect(page.locator('.ant-table-tbody tr').first()).toBeVisible({ timeout: 15_000 });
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
      // 尝试滚到最右：overflow=visible 时 scrollLeft 不会变化。
      content.scrollLeft = content.scrollWidth;
      const maxScrollLeft = content.scrollLeft;
      const toggleTh = header('启用');
      const actionTh = header('操作');
      const result = {
        overflowX,
        content: contentBox,
        maxScrollLeft,
        main: { sw: main.scrollWidth, cw: main.clientWidth, overflowX: getComputedStyle(main).overflowX },
        container: rectOf(container),
        toggle: rectOf(toggleTh),
        action: rectOf(actionTh),
      };
      content.scrollLeft = 0;
      return result;
    });
    test.info().annotations.push({ type: 'R16-B-measured', description: JSON.stringify(m) });

    expect(m.content.sw, '表格内容应比容器宽').toBeGreaterThan(m.content.cw + 1);
    expect(m.overflowX, `ant-table-content overflow-x=${m.overflowX} 必须是可滚动容器`).toMatch(/auto|scroll/);
    expect(m.maxScrollLeft, `scrollLeft 最大只能到 ${m.maxScrollLeft}，说明表格没有内部横滚`).toBeGreaterThan(0);
    expect(m.main.sw, `主内容区不应被迫横向滚动（${m.main.sw} > ${m.main.cw}）`).toBeLessThanOrEqual(m.main.cw + 1);
    expect(Math.abs(m.action.right - m.container.right), `操作列右缘 ${m.action.right} 应贴容器右缘 ${m.container.right}`).toBeLessThanOrEqual(1);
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
});
