// 将待处理审批、工具记录、产物和草稿放在同一屏。只在本组为模型两个只读请求注入故障。
import assert from 'node:assert/strict';
import { join } from 'node:path';

export function activeSession({ fail, measure, expect, out }) {
  const sessionId = 'layout-active';
  const createdAt = new Date().toISOString();
  const title = '把上周的入驻审核 SOP 跑一遍并对比异常记录';
  const session = { sessionId, createdAt, title, kind: 'chat', status: 'running' };
  const steps = [title, '已核对申请清单。', '请确认是否将地址更新到审核台。'].map((content, i) => ({
    seq: i + 1, role: i ? 'assistant' : 'user', content, createdAt,
  }));
  const toolCalls = ['read_file', 'desktop.screenshot', 'desktop.click', 'desktop.type'].map((toolName, i) => ({
    toolName, status: ['succeeded', 'succeeded', 'running', 'pending'][i], callId: `call-${i}`, createdAt,
  }));
  const argsDigest = 'sha256:9c1f2a8f';
  const detail = {
    ...session, steps, stepCount: steps.length, toolCalls, toolCallCount: toolCalls.length, waitingFor: 'approval:ap-1',
    approvals: { pending: 1 }, approvalItems: [{ approvalKey: 'ap-1', callId: 'call-3', toolName: 'desktop.type', argsDigest,
      status: 'pending', reason: '将修改审核台中的地址字段', preview: '修改审核台 · 地址字段', canDecide: true, createdAt }],
    artifacts: ['review-report.md', 'diff-A2041.png'].map((name, id) => ({ id: `file-${id}`, name, size: 4800, createdAt })),
  };
  const base = `/api/agent/sessions/${sessionId}`;
  const models = new Map([
    ['/api/agent/models/available', { aliases: [], models: [], defaultSelection: { alias: null, provider: null, model: null }, restrictedByPolicy: false }],
    [`${base}/model-preference`, { sessionId, alias: null, provider: null, model: null, isDefault: true }],
  ]);
  const empty = { items: [], total: 0 };
  const data = new Map([
    ['/api/workbench/sessions', { items: [session], total: 1 }], [`/api/workbench/sessions/${sessionId}`, detail],
    [`${base}/ask-user`, empty], [`${base}/attachments`, empty], ['/api/agent/session-bookmarks', empty],
  ]);
  const injected = new WeakSet();
  const failed = new Set(), recovered = new Set();
  const writes = [];
  let offline = fail;

  async function mount(page, origin) {
    await page.route(`${origin}/api/**`, route => {
      const request = route.request();
      const key = new URL(request.url()).pathname;
      if (request.method() !== 'GET') {
        if (key === '/api/auth/sse-ticket') return route.fallback();
        writes.push(`${request.method()} ${key}`);
        return route.fulfill({ status: 405, json: { message: 'Read-only check' } });
      }
      // 保持活跃会话的模拟 SSE 请求直到本场景关闭，避免立即 EOF 引发循环刷新。
      if (request.resourceType() === 'eventsource' && key.startsWith('/api/workbench/')) return;
      if (models.has(key)) {
        if (offline) {
          injected.add(request);
          failed.add(key);
          return route.fulfill({ status: 404, json: { message: `fixture missing: GET ${key}` } });
        }
        if (fail) recovered.add(key);
        return route.fulfill({ json: models.get(key) });
      }
      return data.has(key) ? route.fulfill({ json: data.get(key) }) : route.fallback();
    });
    // 短时全局浮层会消失，不能只检查最终截图。
    await page.addInitScript(() => {
      window.peakNotices = 0;
      new MutationObserver(() => {
        window.peakNotices = Math.max(window.peakNotices, document.querySelectorAll('.ant-message-notice').length);
      }).observe(document, { subtree: true, childList: true });
    });
  }

  async function probe(page, metrics) {
    const id = key => page.getByTestId(key);
    const draft = '继续核对其余审核记录，并列出所有差异。';
    const input = id('workbench-composer-input');
    await expect(id('workbench-approval-card')).toBeVisible();
    await input.fill(draft);
    if (!await id('workbench-inspector').isVisible()) await id('workbench-center-inspector-toggle').click();
    await expect(id('workbench-inspector-facts')).toContainText('review-report.md');
    await page.mouse.move(0, 0);
    await id('workbench-inspector-approval').click();
    await expect(id('workbench-approval-card')).toBeFocused();
    await expect(input).toHaveValue(draft);
    metrics.timeline = await id('workbench-center-timeline').evaluate(measure);
    assert(metrics.timeline.height >= 540 && metrics.timeline.width >= 500, '三栏会话的正文区域过小');
    for (const key of ['approval-decision-deny', 'approval-decision-grant-once', 'stop', 'send']) {
      const button = id(`workbench-${key}`);
      await expect(button).toBeEnabled();
      const rect = metrics[key] = await button.evaluate(measure);
      assert(rect.inside && rect.hit && Math.min(rect.width, rect.height) >= 24, `${key} 被遮挡或点击区过小`);
    }
    metrics.writes = writes;
    if (!fail) {
      const card = id('workbench-approval-card');
      const summary = card.locator('summary');
      const digest = card.getByText(argsDigest, { exact: true });
      await expect(digest).toBeHidden();
      await summary.press('Enter');
      await expect(digest).toBeVisible();
      await expect(summary).toBeFocused();
      await expect(input).toHaveValue(draft);
      assert.deepEqual(writes, [], 'Enter 只应展开参数摘要，不应提交审批');
      return;
    }
    metrics.failed = [...failed];
    assert.equal(failed.size, models.size, '没有覆盖目录和偏好两个故障');
    metrics.peakNotices = await page.evaluate(() => window.peakNotices);
    await page.screenshot({ path: join(out, 'active-model-failure.png'), animations: 'disabled' });
    assert.equal(metrics.peakNotices, 0, '模型读取失败不应弹出全局消息');
    await expect(id('session-model-load-indicator')).toBeVisible();
    await id('session-model-selector-trigger').click();
    await expect(id('session-model-load-error')).toBeInViewport();
    offline = false;
    await id('session-model-retry').click();
    await expect.poll(() => recovered.size).toBe(models.size);
    metrics.recovered = [...recovered];
    await expect(id('session-model-load-indicator')).toBeHidden();
    await expect(id('session-model-load-error')).toBeHidden();
    await expect(input).toHaveValue(draft);
    assert.deepEqual(writes, [], '模型配置重试只应发起读取');
  }

  return { path: `/workbench?session=${sessionId}`, mount, probe,
    injectedFailure: response => response.status() === 404 && injected.has(response.request()) };
}
