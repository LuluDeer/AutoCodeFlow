/** provider 自检：safeStorage 加密、脱敏、OpenAI 兼容归一化、错误/超时。 */
import * as assert from 'node:assert/strict';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-local-provider-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import {
  chatCompletionsUrl,
  getProviderViews,
  isSameProviderOrigin,
  maskBaseUrl,
  providerBaseUrlOrigin,
  providerKeyIsEncrypted,
  resolveProviderLlm,
  saveLocalProvider,
  type LocalAgentProviderRecord,
  type LocalProviderConfigStore,
} from './provider';
import { setSafeStorageLoader, decryptToken, type SafeStorageLike } from '../token-crypto';
import type { LocalProviderConfig } from './types';

function adapter(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad');
      return s.slice(4);
    },
  };
}

function memoryStore(): LocalProviderConfigStore & { rows: LocalAgentProviderRecord[] } {
  const rows: LocalAgentProviderRecord[] = [];
  return {
    rows,
    getLocalAgentProviders: () => rows.map((r) => ({ ...r })),
    setLocalAgentProviders: (next) => { rows.splice(0, rows.length, ...next.map((r) => ({ ...r }))); },
  };
}

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

async function main(): Promise<void> {
  setSafeStorageLoader(adapter);
  const store = memoryStore();
  const config: LocalProviderConfig = {
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1/',
    apiKey: 'sk-selftest-secret',
    model: 'qwen2.5:7b',
    temperature: 0.2,
    maxTokens: 512,
  };

  // 1. URL 归一化与掩码
  assert.equal(chatCompletionsUrl(config.baseUrl), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(chatCompletionsUrl('http://x/v1/chat/completions'), 'http://x/v1/chat/completions');
  assert.equal(maskBaseUrl(config.baseUrl).includes('11434'), true);
  assert.equal(maskBaseUrl(config.baseUrl).includes('sk-'), false);

  // 2. 保存加密 + 列表脱敏
  assert.deepEqual(saveLocalProvider(store, { id: 'local-1', config }), { saved: true });
  assert.equal(providerKeyIsEncrypted(store.rows[0]), true);
  assert.equal(JSON.stringify(store.rows).includes('sk-selftest-secret'), false);
  const views = getProviderViews(store);
  assert.equal(views.length, 1);
  assert.equal(views[0].apiKeyMasked, true);
  assert.equal(views[0].apiKeyPlaintext, false, '加密信封的 key 不报明文');
  assert.equal(views[0].model, 'qwen2.5:7b');
  assert.equal(JSON.stringify(views).includes('sk-selftest-secret'), false);

  // 3. fetch 直连成功 + 认证头 + 按 model 字符串解析 provider
  let seen: RequestInit | null = null;
  const llm = resolveProviderLlm('qwen2.5:7b', store, {
    fetchImpl: (async (_url, init) => {
      seen = init ?? null;
      return response({ choices: [{ message: { content: '{"ok":true}' } }] });
    }) as typeof fetch,
  });
  const out = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.deepEqual(out, { ok: true, content: '{"ok":true}' });
  assert.equal((seen as any).method, 'POST');
  assert.equal((seen as any).headers.authorization, 'Bearer sk-selftest-secret');
  const body = JSON.parse(String((seen as any).body));
  assert.equal(body.model, 'qwen2.5:7b');
  assert.equal(body.max_tokens, 512);

  // 4. 错误归一化（HTTP 500）
  const failed = resolveProviderLlm('local-1', store, {
    fetchImpl: (async () => response({ error: { message: 'boom' } }, 500)) as typeof fetch,
  });
  const err = await failed.chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(err.ok, false);
  assert.equal(err.content, '');
  assert.match(err.error ?? '', /500/);
  assert.match(err.error ?? '', /boom/);

  // 5. 超时归一化 + 空 provider 明确报错
  const slow = resolveProviderLlm('local-1', store, {
    timeoutMs: 5,
    fetchImpl: (async (_url, init) => new Promise<Response>((_resolve, reject) => {
      (init?.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')));
    })) as typeof fetch,
  });
  const timeout = await slow.chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(timeout.ok, false);
  assert.match(timeout.error ?? '', /超时/);
  assert.throws(() => resolveProviderLlm('missing', memoryStore()), /请先配置本地模型/);

  // 6. ADR-012 兼容降级：无 keyring 时带 key 的 provider 仍能保存（明文 + warn），
  //    严格模式（EXECUTOR_REQUIRE_ENCRYPTED_TOKEN）才 fail-closed。
  setSafeStorageLoader(null);
  const noKeyring = memoryStore();
  const savedPlain = saveLocalProvider(noKeyring, {
    id: 'no-keyring',
    config: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', apiKey: 'sk-plain' },
  });
  assert.deepEqual(savedPlain, { saved: true }, '默认兼容模式必须能保存（离线起步不卡死）');
  assert.equal(noKeyring.rows[0].apiKeyEnc, 'sk-plain', '无 keyring 存明文');
  assert.equal(providerKeyIsEncrypted(noKeyring.rows[0]), false, '如实标记未加密');
  assert.equal(decryptToken(noKeyring.rows[0].apiKeyEnc), 'sk-plain', '明文路径可读回');
  const plainViews = getProviderViews(noKeyring);
  assert.equal(plainViews[0].apiKeyMasked, true, '明文 key 仍然只报"已配置"');
  assert.equal(plainViews[0].apiKeyPlaintext, true, '明文 key 必须如实报 apiKeyPlaintext=true');
  // 无 key / 空态一律 false：警告不得在空态或"未配置密钥"的 provider 上出现。
  const emptyKeyring = memoryStore();
  emptyKeyring.rows.push({ id: 'no-key', label: 'no-key', baseUrl: 'http://x/v1', model: 'm', enabled: true });
  const emptyViews = getProviderViews(emptyKeyring);
  assert.equal(emptyViews[0].apiKeyMasked, false);
  assert.equal(emptyViews[0].apiKeyPlaintext, false, '无 key 的 provider 不报明文');
  assert.equal(getProviderViews(memoryStore()).length, 0, '空态列表无 provider');
  process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN = '1';
  try {
    assert.throws(
      () => saveLocalProvider(memoryStore(), {
        id: 'strict', config: { kind: 'openai-compatible', baseUrl: 'http://x/v1', model: 'm', apiKey: 'sk-x' },
      }),
      /严格模式/,
    );
  } finally {
    delete process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN;
  }

  // 7. P2-A：baseUrl origin 变更时，掩码/未提供的 apiKey 不得复用旧 key。
  //    旧实现只按 `key === '******'` 保留旧 apiKeyEnc，baseUrl 可任意改写 ⇒
  //    下一次请求会把 Bearer key 发到攻击者 host。
  setSafeStorageLoader(adapter);
  {
    const originStore = memoryStore();
    const originConfig: LocalProviderConfig = {
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'origin-model',
      apiKey: 'sk-origin-secret',
    };
    saveLocalProvider(originStore, { id: 'origin-guard', config: originConfig });
    const originalRecord = { ...originStore.rows[0] };

    // 7a. 未提供 apiKey + 换到攻击者 origin ⇒ 拒绝且旧配置原样保留（不静默丢 key）。
    assert.throws(
      () => saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://evil.example.com/v1', model: 'origin-model' },
      }),
      /baseUrl 变更后需重新输入 API Key/,
    );
    assert.equal(originStore.rows[0].baseUrl, originalRecord.baseUrl, '拒绝保存不得写入新 baseUrl');
    assert.equal(originStore.rows[0].apiKeyEnc, originalRecord.apiKeyEnc, '拒绝保存不得丢/迁旧 key');

    // 拒绝后下一次请求仍只发往旧 origin、只带旧 key（不产生向 evil 的请求）。
    let seenUrl = '';
    let seenAuth = '';
    const guardedLlm = resolveProviderLlm('origin-guard', originStore, {
      fetchImpl: (async (url, init) => {
        seenUrl = String(url);
        seenAuth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '');
        return response({ choices: [{ message: { content: 'ok' } }] });
      }) as typeof fetch,
    });
    assert.deepEqual(await guardedLlm.chat({ messages: [{ role: 'user', content: 'x' }] }), { ok: true, content: 'ok' });
    assert.equal(seenUrl, 'https://api.example.com/v1/chat/completions');
    assert.equal(seenAuth, 'Bearer sk-origin-secret');

    // 7b. 掩码哨兵同样不得跨 origin 复用。
    assert.throws(
      () => saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://evil.example.com/v1', model: 'origin-model', apiKey: '******' },
      }),
      /baseUrl 变更后/,
    );

    // 7c. 同 origin：默认端口归一（443 省略）与路径变化 ⇒ 允许，旧 key 保留。
    assert.equal(providerBaseUrlOrigin('https://api.example.com/v1'), 'https://api.example.com');
    assert.equal(providerBaseUrlOrigin('https://api.example.com:443/v2'), 'https://api.example.com');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'https://api.example.com:443'), true);
    assert.equal(isSameProviderOrigin('http://api.example.com', 'http://api.example.com:80'), true);
    assert.equal(isSameProviderOrigin('https://API.example.com/v1', 'https://api.example.com/v2'), true,
      'host 大小写归一且路径不参与 origin');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'http://api.example.com'), false, 'scheme 变化算变更');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'https://api.example.com:8443'), false, '非默认端口算变更');
    assert.equal(isSameProviderOrigin('not a url', 'https://api.example.com'), false, '非法 URL fail-closed');
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://api.example.com:443/v2', model: 'origin-model-2' },
      }),
      { saved: true },
    );
    assert.equal(originStore.rows[0].apiKeyEnc, originalRecord.apiKeyEnc, '同 origin 掩码复用旧 key');
    assert.equal(originStore.rows[0].baseUrl, 'https://api.example.com:443/v2');

    // 7d. 换 origin 但显式提供新 key ⇒ 允许并用新 key。
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://new.example.com/v1', model: 'origin-model', apiKey: 'sk-new-secret' },
      }),
      { saved: true },
    );
    assert.equal(decryptToken(originStore.rows[0].apiKeyEnc), 'sk-new-secret');

    // 7e. 换 origin 且显式传空串（清空 key）⇒ 允许，不残留旧 key。
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://new2.example.com/v1', model: 'origin-model', apiKey: '' },
      }),
      { saved: true },
    );
    assert.equal(originStore.rows[0].apiKeyEnc, undefined, '显式清空后不得复用旧 key');

    // 7f. 旧 provider 本来就没有 key：换 origin 不拦截（无泄露面）。
    const keylessStore = memoryStore();
    saveLocalProvider(keylessStore, {
      id: 'keyless',
      config: { kind: 'openai-compatible', baseUrl: 'http://a.example.com/v1', model: 'm' },
    });
    assert.deepEqual(saveLocalProvider(keylessStore, {
      id: 'keyless',
      config: { kind: 'openai-compatible', baseUrl: 'http://b.example.com/v1', model: 'm' },
    }), { saved: true });
    assert.equal(keylessStore.rows[0].baseUrl, 'http://b.example.com/v1');
  }

  console.log('local-agent/provider selftest ok');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
