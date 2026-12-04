/** relay 解锁自检：注入 fetch 的成功/失败/信封 + 参数缺失 fail-fast。 */
import * as assert from 'node:assert/strict';
import {
  createRelayLlmFactory,
  RELAY_MODEL_LITERAL,
  type RelayFetchImpl,
  type RelayLlmDeps,
} from './relay-llm';

const BASE: RelayLlmDeps = {
  adminApiUrl: 'http://127.0.0.1:12345/',
  executorToken: 'tok-123',
  address: '127.0.0.1:8002',
  workDir: '/tmp/workspace',
};

async function main(): Promise<void> {
  // 1. relay 成功：解 admin-api 信封，model 字面量被忽略，请求形状正确
  {
    let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
    const fetchImpl: RelayFetchImpl = async (url, init) => {
      seen = { url, headers: init.headers, body: init.body };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 200, message: 'ok', data: { content: 'relay answer' } }),
      };
    };
    const llm = createRelayLlmFactory({ ...BASE, fetchImpl })(RELAY_MODEL_LITERAL);
    const res = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(res, { ok: true, content: 'relay answer' });
    assert.equal(seen!.url, 'http://127.0.0.1:12345/api/agent-collab/llm');
    assert.equal(seen!.headers.Authorization, 'Bearer tok-123');
    assert.deepEqual(JSON.parse(seen!.body), {
      address: '127.0.0.1:8002',
      messages: [{ role: 'user', content: 'hi' }],
    });
  }

  // 2. relay 失败：HTTP 503 归一为 {ok:false,error}，不带原始 body
  {
    const fetchImpl: RelayFetchImpl = async () => ({
      ok: false,
      status: 503,
      text: async () => 'upstream down secret',
    });
    const llm = createRelayLlmFactory({ ...BASE, fetchImpl })('any-model');
    const res = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(res.ok, false);
    assert.equal(res.content, '');
    assert.match(res.error ?? '', /503/);
    assert.equal(JSON.stringify(res).includes('secret'), false);
  }

  // 3. 非法 JSON / 空内容失败
  {
    const bad: RelayFetchImpl = async () => ({ ok: true, status: 200, text: async () => 'not json' });
    const empty: RelayFetchImpl = async () => ({
      ok: true, status: 200, text: async () => JSON.stringify({ content: '' }),
    });
    const badRes = await createRelayLlmFactory({ ...BASE, fetchImpl: bad })(RELAY_MODEL_LITERAL)
      .chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(badRes.ok, false);
    assert.match(badRes.error ?? '', /JSON/);
    const emptyRes = await createRelayLlmFactory({ ...BASE, fetchImpl: empty })(RELAY_MODEL_LITERAL)
      .chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(emptyRes.ok, false);
    assert.match(emptyRes.error ?? '', /未返回内容/);
  }

  // 4. 参数缺失 fail-fast（不是降级到空 client）
  {
    assert.throws(() => createRelayLlmFactory({ ...BASE, adminApiUrl: '' }), /缺少 adminApiUrl/);
    assert.throws(() => createRelayLlmFactory({ ...BASE, executorToken: '' }), /缺少 executorToken/);
    assert.throws(() => createRelayLlmFactory({ ...BASE, address: '  ' }), /缺少 address/);
    assert.throws(() => createRelayLlmFactory({ ...BASE, workDir: '' }), /缺少 workDir/);
  }

  console.log('local-agent/relay-llm selftest ok (4 cases)');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
