/**
 * 自测环境语言预置：必须在 import ConnectionPanel / i18n 之前加载。
 *
 * ConnectionPanel 顶部 `const t = createCfgTexts(resolveRendererLocale(() => navigator.language))`
 * 在模块加载时求值一次（与 acf-console/components/shared.tsx 同款写法）；Node 默认
 * navigator.language = 'en-US'，会把浮层按钮渲成英文，而真机以 --lang=zh-CN 启动。
 * 这里把自测环境固定成中文，使单一来源文案断言只校验中文那一条。
 *
 * Node 的 globalThis.navigator 是 configurable getter，普通赋值不会生效，
 * 必须 Object.defineProperty 覆盖。
 */
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' },
  configurable: true,
  writable: true,
});

export {};
