// Force the wizard in an isolated profile. Two paths on the saved loopback
// origin exercise the real config:test-connection IPC without external traffic.
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

test('Wizard ignores late results and allows testing the edited address immediately', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wizard-connection-'));
  const requests = new Map();
  const server = http.createServer((req, res) => {
    if (req.url === '/old/api/health' || req.url === '/new/api/health') {
      requests.set(req.url, res);
    } else {
      res.writeHead(404).end();
    }
  });
  function reply(requestPath, status) {
    const response = requests.get(requestPath);
    if (response && !response.destroyed) response.writeHead(status).end();
  }

  let app;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
      adminApiUrl: origin,
      autoStartExecutor: false,
      uiLanguage: 'zh',
    }));
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['--no-sandbox', '--lang=zh-CN', path.join(__dirname, '..', 'dist', 'main', 'index.js')],
      env: {
        ...process.env,
        LANG: 'zh_CN.UTF-8',
        LC_ALL: 'zh_CN.UTF-8',
        ELECTRON_USER_DATA_DIR: userData,
        ACF_FORCE_WIZARD: '1',
      },
    });
    const wizard = await app.firstWindow();
    await wizard.getByRole('button', { name: '开始配置' }).click();
    const address = wizard.locator('#wizard-admin-url');
    const result = wizard.locator('#wizard-admin-url-result');
    const loading = wizard.getByRole('button', { name: /测试中/ });
    const next = wizard.getByRole('button', { name: '下一步' });
    // Wait for real config prefill; both addresses below are distinct paths
    // on this allowed origin, not exceptions to the main-process network policy.
    await expect(address).toHaveValue(origin);

    await address.fill(`${origin}/old`);
    await address.press('Enter');
    await expect.poll(() => requests.has('/old/api/health'), { timeout: 3_000 }).toBe(true);
    await expect(loading).toBeVisible();
    await expect(next).toBeDisabled();

    await address.fill(`${origin}/new`);
    // Release A and use Playwright's assertion retry as the response barrier.
    // On the old renderer this wrongly becomes A's success under B's input.
    reply('/old/api/health', 200);
    await expect(wizard.getByText(/尚未通过连接测试/)).toBeVisible();
    await expect(result).toHaveCount(0);
    await expect(wizard.getByRole('button', { name: '测试连接', exact: true })).toBeEnabled();
    await address.press('Enter');
    await expect.poll(() => requests.has('/new/api/health'), { timeout: 3_000 }).toBe(true);
    reply('/new/api/health', 503);

    await expect(result).toContainText('HTTP 503');
    await expect(address).toHaveAttribute('aria-invalid', 'true');
    await expect(wizard.getByRole('button', { name: '再测一次' })).toBeEnabled();
    await expect(next).toBeEnabled();

    // A pending test for a superseded address must not block testing the new
    // address, nor clear its feedback when the old reply arrives later.
    requests.delete('/old/api/health');
    requests.delete('/new/api/health');
    await address.fill(`${origin}/old`);
    await address.press('Enter');
    await expect.poll(() => requests.has('/old/api/health'), { timeout: 3_000 }).toBe(true);
    await address.fill(`${origin}/new`);
    await wizard.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect.poll(() => requests.has('/new/api/health'), { timeout: 3_000 }).toBe(true);
    reply('/old/api/health', 503);
    reply('/new/api/health', 200);
    await expect(result).toContainText('连接成功');
    await expect(address).not.toHaveAttribute('aria-invalid', 'true');
  } finally {
    for (const response of requests.values()) response.destroy();
    try {
      if (app) await app.close();
    } finally {
      server.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  }
});

for (const { uiLanguage, skipLabel, modelRequirement } of [
  { uiLanguage: 'zh', skipLabel: '跳过，仅本地使用', modelRequirement: /无需连接中台.*创建首个任务前需配置模型/ },
  { uiLanguage: 'en', skipLabel: 'Skip and use locally', modelRequirement: /No platform connection is needed.*Set up a model before starting your first task/ },
]) {
  test(`Wizard explains the first-task model requirement without requiring the platform (${uiLanguage})`, async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wizard-offline-'));
    let app;
    try {
      fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ uiLanguage }));
      app = await electron.launch({
        executablePath: require('electron'),
        args: ['--no-sandbox', path.join(__dirname, '..', 'dist', 'main', 'index.js')],
        env: { ...process.env, ELECTRON_USER_DATA_DIR: userData, ACF_FORCE_WIZARD: '1' },
      });
      const wizard = await app.firstWindow();
      await expect(wizard.getByRole('button', { name: skipLabel })).toBeEnabled();
      const hint = wizard.getByTestId('wizard-offline-hint');
      await expect(hint).toBeVisible();
      await expect(hint).toHaveText(modelRequirement);
    } finally {
      try {
        if (app) await app.close();
      } finally {
        fs.rmSync(userData, { recursive: true, force: true });
      }
    }
  });
}
