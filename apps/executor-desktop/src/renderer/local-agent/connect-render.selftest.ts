import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ConnectionPanel from './components/ConnectionPanel';
import { setConnLocale } from './texts-connect';
import type { ConnectionApi, ConnectionStatus, LocalProgram } from './connection-api';

async function main(): Promise<void> {
  setConnLocale('zh');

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

  console.log('connect-render selftest ok (1 case)');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
