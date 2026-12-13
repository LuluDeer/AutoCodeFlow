import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectionApi, ConnectionStatus, LocalProgram } from './connection-api';

/** 取某个 testid 的 <button> 开标签原文（断言可点击性 / 主次样式用）。 */
function buttonTag(html: string, testid: string): string {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testid}"[^>]*>`));
  return match ? match[0] : '';
}

function textOf(html: string, testid: string): string {
  const match = html.match(new RegExp(`data-testid="${testid}"[^>]*>([^<]*)<`));
  return match ? match[1] : '';
}

async function main(): Promise<void> {
  // ESM 静态 import 会被提升，故先动态准备环境，再动态导入读取 navigator.language 的
  // 渲染层模块。ConnectionPanel 顶部的 t 在模块加载时求值一次，必须在 import 之前
  // 让 navigator.language === 'zh-CN'（与真机 --lang=zh-CN 一致）。
  await import('./connect-render.locale');
  const { default: ConnectionPanel, openConnectionConfig } = await import('./components/ConnectionPanel');
  const { setConnLocale } = await import('./texts-connect');
  const { createCfgTexts } = await import('../i18n');
  const { getConnectionStatus, normalizeConnectionStatus, setConnStatusLocale } = await import('./connection-api');

  setConnLocale('zh');
  setConnStatusLocale('zh');

  const status: ConnectionStatus = {
    state: 'connected',
    reason: 'ok',
    message: '中台连接正常',
    checkedAt: '2026-11-29T11:00:00.000Z',
    baseUrlMasked: 'http://127.0.0.1:3105',
    version: '2.1.0',
  };
  const programs: LocalProgram[] = [
    { id: 'e-1', name: 'Office-PC', status: 'ONLINE', address: '10.0.0.5:8002' },
    { id: 'e-2', name: 'Lab-Box', status: 'OFFLINE', address: '10.0.0.6:8002' },
  ];
  let listed = 0;
  const api: ConnectionApi = {
    getConnectionStatus: async () => status,
    probeConnection: async () => status,
    listLocalPrograms: async () => { listed += 1; return programs; },
  };

  const html = renderToStaticMarkup(React.createElement(ConnectionPanel, {
    api,
    initialStatus: status,
    initialPrograms: programs,
    autoLoad: false,
  }));

  assert.match(html, /已连接/);
  assert.match(html, /经中台转发/);
  assert.match(html, /Office-PC/);
  assert.match(html, /10\.0\.0\.5:8002/);
  assert.match(html, /ONLINE/);
  assert.match(html, /Lab-Box/);
  assert.equal(html.includes('secret-token'), false);
  assert.equal(listed, 0, 'SSR 替身渲染不应触发副作用刷新');

  // ── 缺陷 1a：桥返回 { ok, data } 信封时，getConnectionStatus 必须拆出 data ──
  // 反假绿依据：修复前 ConnectionPanel 首载写的是 bridge.getConnectionStatus().then(setStatus)，
  // 把整个信封当状态 ⇒ state/reason 全为 undefined。
  const unconfigured: ConnectionStatus = {
    state: 'unconfigured',
    reason: 'unconfigured',
    message: '尚未配置中台地址',
    checkedAt: '',
    baseUrlMasked: '',
    version: '',
  };
  const envelopeApi: ConnectionApi = {
    getConnectionStatus: async () => ({ ok: true, data: unconfigured }) as unknown as ConnectionStatus,
    probeConnection: async () => ({ ok: true, data: unconfigured }) as unknown as ConnectionStatus,
    listLocalPrograms: async () => [],
  };
  assert.deepEqual(await getConnectionStatus(envelopeApi), unconfigured, '必须拆信封取 data');
  // normalizeConnectionStatus 只是形状守卫、不拆信封：整份信封没有合法 state ⇒ 必须落 unknown，
  // 绝不把它猜成任何真实状态（更不能猜成「已连接」）。
  assert.deepEqual(
    normalizeConnectionStatus({ ok: true, data: unconfigured }),
    { state: 'unknown', reason: 'not_probed', message: '', checkedAt: '', baseUrlMasked: '', version: '' },
  );

  // ── 缺陷 1b：非法/残缺状态不得渲染出孤立的「·」──
  const renderWith = (initial: unknown): string => renderToStaticMarkup(React.createElement(ConnectionPanel, {
    api,
    initialStatus: initial as ConnectionStatus,
    autoLoad: false,
    autoLoadLocalApps: false,
  }));
  const envelopeHtml = renderWith({ ok: true, data: unconfigured });
  assert.equal(textOf(envelopeHtml, 'connection-state'), '未知', '信封当状态 ⇒ 应显示安全的「未知」态');
  assert.ok(!envelopeHtml.includes(' · '), '不得渲染孤立的分隔符');
  assert.equal(
    (envelopeHtml.match(/data-state="([^"]*)"/) ?? [])[1],
    'unknown',
    '非法 state 的分区 data-state 必须是显式的 unknown（不得是 null / 任意伪造值）',
  );
  // reason 非法：不得留下空片段，也不得给「未配置」配上「配置已保存…」这种自相矛盾的原因。
  assert.equal(
    textOf(renderWith({ ...unconfigured, reason: 'not-a-reason' }), 'connection-state'),
    '未配置 · 尚未配置中台',
  );
  assert.equal(textOf(renderWith(unconfigured), 'connection-state'), '未配置 · 尚未配置中台');

  setConnStatusLocale('en');
  assert.equal(textOf(renderWith(null), 'connection-state'), 'Unknown', '未知态文案必须 zh/en 成对');
  setConnStatusLocale('zh');

  // ── 缺陷 2：未配置态的主行动是「去配置平台地址」，其它状态不出现 ──
  const unconfiguredHtml = renderToStaticMarkup(React.createElement(ConnectionPanel, {
    api,
    initialStatus: unconfigured,
    autoLoad: false,
    autoLoadLocalApps: false,
  }));
  const openConfig = buttonTag(unconfiguredHtml, 'connection-open-config');
  assert.ok(openConfig, '未配置态必须渲染「去配置平台地址」入口');
  assert.ok(!/disabled/.test(openConfig), '「去配置平台地址」必须可点击');
  assert.match(openConfig, /btn-primary/, '未配置态下它才是主行动');
  const guideActionZh = createCfgTexts('zh')('acfConsole.guide.action');
  const guideActionEn = createCfgTexts('en')('acfConsole.guide.action');
  assert.equal(guideActionZh, '去配置平台地址', '原文案键必须仍是 zh/en 成对的那一条');
  assert.equal(guideActionEn, 'Open platform settings');
  const renderedGuideAction = textOf(unconfiguredHtml, 'connection-open-config');
  // 环境已固定为中文，单一来源断言只认中文那一条；不用「中英皆可」削弱校验。
  assert.equal(
    renderedGuideAction, guideActionZh,
    `中文环境下「去配置平台地址」必须来自 acfConsole.guide.action，实得「${renderedGuideAction}」`,
  );
  assert.match(buttonTag(unconfiguredHtml, 'connection-reconnect'), /btn-outline/, '未配置态下「连接」降级为次要按钮');
  for (const known of ['connecting', 'connected', 'unreachable', 'auth_invalid']) {
    const other = renderWith({ ...status, state: known, reason: 'network' });
    assert.ok(!other.includes('connection-open-config'), `${known} 态不应出现「去配置平台地址」`);
  }
  assert.ok(!renderWith({ ok: true, data: unconfigured }).includes('connection-open-config'), '未知态不冒充未配置');

  // ── 缺陷 2：跳转行为与 ConsoleHeader 同名按钮逐字同序 ──
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const marked: Record<string, unknown> = {};
  const NativeCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  const nativeWindow = globalThis.window;
  const windowStub = {
    dispatchEvent(event: { type: string; detail: unknown }) { dispatched.push(event); return true; },
    ...marked,
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: windowStub,
  });
  try {
    openConnectionConfig();
  } finally {
    globalThis.CustomEvent = NativeCustomEvent;
    if (nativeWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: nativeWindow });
  }
  assert.deepEqual(dispatched.map((event) => event.type), ['acf:switch-tab', 'acf:open-connection-config']);
  assert.deepEqual(dispatched[0].detail, { tab: 'config' }, '第一步：切到配置页');
  assert.equal((windowStub as Record<string, unknown>).__acfOpenConnectionConfigPending, true, '第二步：打跨挂载时序标记（配置页未挂载时不丢深链）');
  assert.equal(dispatched[1].type, 'acf:open-connection-config', '第三步：派发定位到「连接与身份」分区的深链事件');

  console.log('connect-render selftest ok (base 1 case + defect-1 envelope/unknown guard + defect-2 config entry)');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
