/**
 * 桥面递归收集器（纯函数，零外部依赖）。
 *
 * Round17 守卫加固：原 e2e 守卫用 `Object.keys(window.electronAPI)`，只能看到
 * 顶层键；Round2 起 `acfConsole` 是嵌套对象，往里加任何方法顶层键集合不变，
 * 白名单恒绿——守卫名存实亡。本函数改为递归收集 `parent.child` 形式的方法名，
 * 使嵌套桥面上任何新增方法都会进入断言集合。
 *
 * 策略（深度 ≤2）：
 *   - 第 1 层：保留所有可枚举键（兼容旧 Object.keys 语义，含 bootTheme 这类值）；
 *   - 第 2 层：只收 `typeof value === 'function'` 的可枚举方法名，跳过数据字段；
 *   - 第 3 层及以上：不展开，防止意外把普通嵌套对象结构卷入桥面白名单。
 *
 * 函数体完全自包含，既可被 Node 侧 selftest 直接调用，也可原样交给
 * Playwright `page.evaluate(collectBridgeSurface)` 注入渲染进程执行。
 */
function collectBridgeSurface(bridge) {
  // 无参时由渲染进程自己取 window.electronAPI（page.evaluate 无法把含函数的
  // 桥对象跨进程传回来）；Node 侧 selftest 显式传 mock，两边共用同一函数体。
  const target = bridge !== undefined
    ? bridge
    : (typeof window !== 'undefined' ? window.electronAPI : undefined);
  const MAX_DEPTH = 2;
  const out = [];

  function walk(obj, prefix, depth) {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
      const name = prefix ? `${prefix}.${key}` : key;
      // 顶层保留所有键；更深层只收方法名，避免非函数数据字段污染白名单。
      if (depth > 1 && typeof value !== 'function') continue;
      out.push(name);
      if (
        depth < MAX_DEPTH &&
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value)
      ) {
        walk(value, name, depth + 1);
      }
    }
  }

  walk(target, '', 1);
  return out;
}

module.exports = { collectBridgeSurface };
