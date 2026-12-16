/**
 * 干预错误条的层叠契约（R13 真浏览器验收缺陷 3）。
 *
 * ## 为什么需要这条守卫
 * 干预失败的错误条（`orch-action-error` / `.acf-orch-banner`）渲染在页面正常流里，
 * 而节点抽屉是一层 `position: fixed; inset: 0` 的全屏遮罩（`.acf-orch-overlay`）。
 * 两者都写裸 `z-index` 时，「谁在上面」只能靠人肉比较两个数字；实测结果就是
 * **错误条被遮罩盖住**：dismiss 按钮可见但 pointer 事件全被遮罩吃掉，用户必须先
 * 关抽屉才能关提示——一次 409 之后提示会一直挂着。
 *
 * 修法：把层级提成 `.acf-orch-page` 上的三个局部令牌（仓库没有全局 `--acf-z-*`，
 * 各文件都是裸数字），并按「用户此刻能操作什么」排序：
 *   scrim(抽屉，被动读面) < banner(活的提示，要能关) < dialog(二次确认模态，最上)。
 *
 * ## 判据
 * jsdom 不做布局，也没有命中测试，组件单测里「点得到」永远为真（等于没测）。
 * 所以这里按项目既有做法（见 `mobile-controls-css.test.ts`）用 postcss 做
 * **结构守卫**：只断言三层令牌成对存在且顺序正确、三个使用点各自消费对应令牌、
 * 错误条所在元素确实处于 `z-index` 生效的定位状态。
 *
 * ## 反证
 *  - 删掉 `.acf-orch-banner` 的 z-index ⇒ 红（错误条退回 auto，被遮罩盖住）；
 *  - 把 `--acf-orch-z-banner` 改到不大于 scrim ⇒ 红（顺序是修法的全部意义）；
 *  - 把错误条的 `position` 去掉 ⇒ 红（`z-index` 对 static 元素无效，改数字也没用）；
 *  - 把 `.acf-orch-overlay--drawer` 的 scrim 令牌删掉 ⇒ 红（抽屉会重新盖住错误条）；
 *  - CSS 文件缺失 / 选择器解析为空 ⇒ 结构红（不许「扫不到就绿」）。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type Declaration, type Rule } from 'postcss';

const CSS_PATH = join(__dirname, '..', 'orchestration.css');

interface Declared {
  selector: string;
  prop: string;
  value: string;
}

function declarations(): Declared[] {
  if (!existsSync(CSS_PATH)) throw new Error(`缺 ${CSS_PATH}（扫描面塌方）`);
  const root = parse(readFileSync(CSS_PATH, 'utf8'));
  const found: Declared[] = [];
  root.walkRules((rule: Rule) => {
    rule.walkDecls((decl: Declaration) => {
      found.push({
        selector: rule.selector.replace(/\s+/g, ' '),
        prop: decl.prop,
        value: decl.value.trim(),
      });
    });
  });
  if (found.length === 0) throw new Error('orchestration.css 解析出 0 条声明（结构红）');
  return found;
}

/** 选择器列表里是否精确包含某个复合选择器（逗号分隔、空白归一）。 */
function declOf(decls: Declared[], selector: string, prop: string): Declared | undefined {
  return decls.find(
    (d) => d.prop === prop && d.selector.split(',').map((s) => s.trim()).includes(selector),
  );
}

function requireDecl(decls: Declared[], selector: string, prop: string): Declared {
  const hit = declOf(decls, selector, prop);
  if (!hit) throw new Error(`缺 ${selector} { ${prop} }（结构红：修法被删掉了）`);
  return hit;
}

describe('R13 干预错误条：错误条必须盖在抽屉遮罩之上', () => {
  it('三个层级令牌成对定义在 .acf-orch-page 上，顺序 scrim < banner < dialog', () => {
    const decls = declarations();
    const scrim = Number(requireDecl(decls, '.acf-orch-page', '--acf-orch-z-scrim').value);
    const banner = Number(requireDecl(decls, '.acf-orch-page', '--acf-orch-z-banner').value);
    const dialog = Number(requireDecl(decls, '.acf-orch-page', '--acf-orch-z-dialog').value);

    expect(Number.isFinite(scrim), '--acf-orch-z-scrim 必须是数字').toBe(true);
    expect(Number.isFinite(banner), '--acf-orch-z-banner 必须是数字').toBe(true);
    expect(Number.isFinite(dialog), '--acf-orch-z-dialog 必须是数字').toBe(true);
    // 抽屉（被动读面）在下：否则 dismiss 的 pointer 仍被遮罩吃掉（缺陷本体）。
    expect(banner).toBeGreaterThan(scrim);
    // 二次确认框（用户正在操作的模态）在最上：错误条不该盖住正在决策的对话框。
    expect(dialog).toBeGreaterThan(banner);
  });

  it('错误条既消费层叠令牌，也确实处于 z-index 生效的定位状态', () => {
    const decls = declarations();
    const zIndex = requireDecl(decls, '.acf-orch-banner', 'z-index');
    expect(zIndex.value).toContain('--acf-orch-z-banner');

    // z-index 只对定位元素生效：static 元素上写多高的 z-index 都是无效声明，
    // 遮罩依旧压住它。这条断言防「有人为了视觉干净把 position 删了」。
    const position = requireDecl(decls, '.acf-orch-banner', 'position').value;
    expect(['relative', 'absolute', 'fixed', 'sticky']).toContain(position);
  });

  it('抽屉遮罩消费 scrim 令牌、确认对话框消费 dialog 令牌（三处成对，不许单改一边）', () => {
    const decls = declarations();
    const drawerZ = requireDecl(decls, '.acf-orch-overlay--drawer', 'z-index');
    expect(drawerZ.value).toContain('--acf-orch-z-scrim');

    const dialogZ = requireDecl(decls, '.acf-orch-overlay', 'z-index');
    expect(dialogZ.value).toContain('--acf-orch-z-dialog');
  });
});
