/**
 * R89：`describeConnectionError` 的行为矩阵。
 *
 * 这条纯函数是 R86-A1 遗留② 的**收口点**：`config:test-connection` 此前把 `err.message` 原样回给
 * 渲染层，而 Node 的网络错误消息里带着**解析后的地址**（`connect ECONNREFUSED 192.168.1.5:3105`）
 * 与 `getaddrinfo ENOTFOUND <hostname>` —— 等于把这条通道变成 **DNS/内网端口探测器**。
 *
 * 修法不是禁私网（桌面端连的就是用户的 admin-api，`192.168.x.x` / `localhost` 是主要形态），
 * 而是**只回错误码文案、不回显解析结果**。本用例钉三件事：
 *  ① 常见 errno 各有稳定中文文案；
 *  ② **任何输入都不可能把地址带出来**（含未知码、注入域名/IP 的消息文本）；
 *  ③ 未知识别为 `未知错误` 而不是把原文回显。
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  describeConnectionError,
  describeConnectionMessage,
  ipv4Rank,
  isUnusableIPv4,
  listLocalIPv4s,
} from './network-util';
// P2-1：config:test-connection 的目标判定与真实探测行为（目标白名单）。
import { testAdminApiConnection } from './connection-probe';
import {
  classifyHostname,
  evaluateConnectionTestUrl,
} from './security-policy';

async function main(): Promise<void> {
  // ① 已知 errno 的稳定文案
  const refused = describeConnectionError('ECONNREFUSED');
  assert.ok(refused.includes('连接被拒绝'), 'ECONNREFUSED 应说清“被拒绝”');
  assert.ok(describeConnectionError('ENOTFOUND').includes('无法解析'), 'ENOTFOUND 应说清“解析不了”');
  assert.ok(describeConnectionError('EAI_AGAIN').includes('无法解析'), 'EAI_AGAIN 同解析失败');
  assert.ok(describeConnectionError('EHOSTUNREACH').includes('不可达'), 'EHOSTUNREACH 应说清“不可达”');
  assert.ok(describeConnectionError('ETIMEDOUT').includes('超时'), 'ETIMEDOUT 应说清“超时”');
  assert.ok(describeConnectionError('ECONNRESET').includes('重置'), 'ECONNRESET 应说清“被重置”');
  assert.ok(describeConnectionError('DEPTH_ZERO_SELF_SIGNED_CERT').includes('TLS'), '证书错误应归到 TLS');

  // ② **不回显地址**：把真实报文形态与「长得像码」的注入都喂进去
  const hostileInputs: unknown[] = [
    'getaddrinfo ENOTFOUND internal.corp.example',
    'connect ECONNREFUSED 192.168.1.5:3105',
    'connect ECONNREFUSED ::1:3105',
    'ECONNREFUSED 10.0.0.7',
    null,
    undefined,
    123,
    { code: 'ECONNREFUSED', address: '10.0.0.7' },
  ];
  for (const input of hostileInputs) {
    const msg = describeConnectionError(input);
    for (const leak of ['192.168.1.5', '10.0.0.7', 'internal.corp.example', '::1', 'getaddrinfo']) {
      assert.ok(!msg.includes(leak), `文案不得包含 ${leak}（输入：${String(input)}）`);
    }
  }

  // ③ 未知码：回显**码本身**（那是常量枚举，不是数据），但不回显 message
  assert.equal(describeConnectionError('ESOMETHINGNEW'), '连接失败（ESOMETHINGNEW）');
  assert.equal(describeConnectionError(undefined), '连接失败（未知错误）');

  // ③-b 英文界面分支：全部已知 errno、防地址回显、未知码与非 errno 报文均输出英文
  assert.ok(describeConnectionError('ECONNREFUSED', 'en').includes('Connection refused'), 'EN ECONNREFUSED');
  assert.ok(describeConnectionError('ENOTFOUND', 'en').includes('could not be resolved'), 'EN ENOTFOUND');
  assert.ok(describeConnectionError('EAI_AGAIN', 'en').includes('could not be resolved'), 'EN EAI_AGAIN');
  assert.ok(describeConnectionError('EHOSTUNREACH', 'en').includes('unreachable'), 'EN EHOSTUNREACH');
  assert.ok(describeConnectionError('ETIMEDOUT', 'en').includes('timed out'), 'EN ETIMEDOUT');
  assert.ok(describeConnectionError('ECONNRESET', 'en').includes('Connection reset'), 'EN ECONNRESET');
  assert.ok(describeConnectionError('DEPTH_ZERO_SELF_SIGNED_CERT', 'en').includes('TLS'), 'EN TLS');
  assert.equal(describeConnectionError('ESOMETHINGNEW', 'en'), 'Connection failed (ESOMETHINGNEW)');
  assert.equal(describeConnectionError(undefined, 'en'), 'Connection failed (unknown error)');
  for (const input of hostileInputs) {
    const msg = describeConnectionError(input, 'en');
    for (const leak of ['192.168.1.5', '10.0.0.7', 'internal.corp.example', '::1', 'getaddrinfo']) {
      assert.ok(!msg.includes(leak), `EN 文案不得包含 ${leak}（输入：${String(input)}）`);
    }
    assert.ok(!/[\u4e00-\u9fff]/.test(msg), `EN 文案不得含中文：${msg}`);
  }
  assert.equal(describeConnectionMessage({ kind: 'ok', statusCode: 200 }, 'en'), 'Connected (HTTP 200)');
  assert.equal(describeConnectionMessage({ kind: 'timeout' }, 'en'), 'Connection timed out (5s)');
  assert.ok(describeConnectionMessage({ kind: 'unsupportedProtocol', protocol: 'ftp:' }, 'en').includes('Unsupported protocol'));
  assert.ok(describeConnectionMessage({ kind: 'httpStatus', statusCode: 502 }, 'en').includes('502'));
  assert.ok(describeConnectionMessage({ kind: 'invalidUrl', detail: 'bad' }, 'en').includes('Invalid URL'));
  assert.equal(describeConnectionMessage({ kind: 'ok', statusCode: 200 }, 'zh'), '连接成功 (HTTP 200)');

  // ④ P1-1（生产实证 2026-10-22）：对外地址**排除段**与排序。
  //
  // 现场：执行器把「第一个非 internal IPv4」当对外地址上报，而装了 Clash 的机器
  // 上第一项恒为 198.18.0.1（fake-ip），于是整个机队上报同一个地址，中台侧
  // 反复告警「多份安装共享一个 address」。
  const denied = [
    '198.18.0.1', // Clash/Meta TUN fake-ip（跨机器相同 —— 本次事故的直接来源）
    '198.19.255.254',
    '169.254.1.1', // link-local
    '127.0.0.1', // loopback
    '0.0.0.0', // 监听地址，不是可路由地址
    '172.17.0.1', // docker 默认桥
    '224.0.0.1', // 多播
    '255.255.255.255',
    '192.0.2.10', // TEST-NET-1
    'not-an-ip',
  ];
  for (const ip of denied) {
    assert.ok(isUnusableIPv4(ip), `${ip} 不应作为对外地址`);
  }
  const allowed = ['192.168.1.40', '10.0.0.7', '172.20.5.5', '100.101.102.103', '8.8.8.8'];
  for (const ip of allowed) {
    assert.ok(!isUnusableIPv4(ip), `${ip} 应可作为对外地址`);
  }

  // 排序：局域网私网优先于 VPN/CGNAT 与公网（[0] 才是调用方的默认选择）。
  assert.ok(ipv4Rank('192.168.1.40') < ipv4Rank('10.0.0.7'), '192.168/16 应优先');
  assert.ok(ipv4Rank('10.0.0.7') < ipv4Rank('172.20.5.5'), '10/8 应优先于 172.16/12');
  assert.ok(ipv4Rank('172.20.5.5') < ipv4Rank('100.101.102.103'), '私网应优先于 CGNAT/Tailscale');
  assert.ok(ipv4Rank('100.101.102.103') < ipv4Rank('8.8.8.8'), 'CGNAT 仍优先于公网');

  // 实机遍历也必须不含被排除段（宿主装了 Clash/WSL/Docker 时尤其明显）。
  for (const ip of listLocalIPv4s()) {
    assert.ok(!isUnusableIPv4(ip), `listLocalIPv4s 返回了不可用地址 ${ip}`);
  }

  // ── ⑤ P2-1：config:test-connection 的 SSRF 式探测闸 ────────────────
  //
  // 反证形态：把任意 http(s) URL 直接丢给 http.get，等于把「连得上/超时/
  // 状态码」变成内网/端口扫描器。下面三组断言分别钉住：
  //   a) 未保存目标拒绝 loopback/私网/link-local/元数据（含 URL 归一化形态）；
  //   b) 已保存 adminApiUrl 的 origin 永远放行（正常私网部署不被误伤）；
  //   c) 真实 loopback server：已保存目标能连通，未保存目标在发请求前被拒，
  //      且错误文案不回显地址（R89 防 oracle 性质保持）。
  {
    const saved = 'http://192.168.1.10:3105';
    const allowedCases = [
      ['http://192.168.1.10:3105', saved],
      ['http://192.168.1.10:3105/prefix', saved],
      ['https://admin.example.com/api', ''],
      ['https://admin.example.com/api', null],
    ] as const;
    for (const [url, savedUrl] of allowedCases) {
      assert.strictEqual(
        evaluateConnectionTestUrl(url, savedUrl).allowed,
        true,
        `P2-1: 合法目标必须放行 ${url}（saved=${String(savedUrl)}）`,
      );
    }
    const blockedCases = [
      'http://127.0.0.1:6379',
      'http://localhost:3001',
      'http://[::1]:3001',
      'http://10.0.0.5',
      'http://172.16.0.1',
      'http://192.168.1.11',
      'http://169.254.169.254/latest/meta-data',
      'http://2130706433', // URL 归一化成 127.0.0.1
      'http://0x7f.0.0.1', // 同上
      'http://[::ffff:127.0.0.1]', // IPv4-mapped IPv6
      'http://100.64.0.1', // CGNAT / Tailscale 段
      'http://198.18.0.1', // Clash fake-ip
      'ftp://admin.example.com',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://user:pass@admin.example.com',
      '',
    ];
    for (const url of blockedCases) {
      assert.strictEqual(
        evaluateConnectionTestUrl(url, saved).allowed,
        false,
        `P2-1: 未保存目标必须拒绝 ${url}`,
      );
    }
    // 分类器单测（URL 归一化后仍要识别）：IPv6 / 元数据 / 公网。
    for (const [host, category] of [
      ['127.0.0.1', 'loopback'],
      ['::1', 'loopback'],
      ['::ffff:7f00:1', 'loopback'],
      ['10.1.2.3', 'private'],
      ['172.20.0.1', 'private'],
      ['192.168.0.1', 'private'],
      ['169.254.169.254', 'metadata'],
      ['fe80::1', 'link-local'],
      ['fd00::1', 'private'],
      ['8.8.8.8', 'public'],
    ] as const) {
      assert.strictEqual(classifyHostname(host), category, `P2-1 host 分类错误: ${host}`);
    }

    // SYNC：handler 必须把**已保存** adminApiUrl 与当前 locale 传给探测实现；
    // 只传 url 会让「已保存 origin 豁免私网」永远失效（未保存目标全被拒），
    // 或让文案不随界面语言。
    const ipc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'ipc-handlers.ts'),
      'utf-8',
    );
    const start = ipc.indexOf("ipcMain.handle('config:test-connection'");
    assert.ok(start >= 0, 'SYNC: 找不到 config:test-connection handler');
    const rest = ipc.slice(start);
    const block = rest.slice(0, rest.indexOf('ipcMain.handle(', 10));
    assert.ok(block.includes('testAdminApiConnection('), 'SYNC: handler 未调用 testAdminApiConnection');
    assert.ok(
      block.includes("configStore.get('adminApiUrl')"),
      'SYNC: handler 必须传已保存 adminApiUrl（否则私网正常部署无法测试）',
    );
    assert.ok(block.includes('currentUiLocale()'), 'SYNC: handler 必须传当前界面语言');

    // 真实 loopback server：已保存目标可通、未保存目标被拒且不泄漏地址。
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests += 1;
      res.statusCode = 200;
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'P2-1: 测试 server 未拿到端口');
    if (address && typeof address === 'object') {
      const localUrl = `http://127.0.0.1:${address.port}`;
      try {
        const okResult = await testAdminApiConnection(localUrl, localUrl);
        assert.strictEqual(okResult.ok, true, 'P2-1: 已保存 origin 的 loopback 必须可测试');
        assert.match(okResult.message, /连接成功|Connected/);
        const requestsBeforeBlocked = requests;
        const blocked = await testAdminApiConnection(localUrl, '');
        assert.strictEqual(blocked.ok, false, 'P2-1: 未保存目标不得发起 loopback 探测');
        assert.strictEqual(requests, requestsBeforeBlocked, 'P2-1: 被拒目标必须零网络请求（反证：不是连完再报错）');
        for (const leak of ['127.0.0.1', String(address.port)]) {
          assert.ok(
            !blocked.message.includes(leak),
            `P2-1: 拒绝文案不得回显地址/端口（防 oracle）: ${blocked.message}`,
          );
        }
        const badProtocol = await testAdminApiConnection('ftp://admin.example.com', '');
        assert.match(badProtocol.message, /仅支持|Unsupported/);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  }

  console.log(
    'network-util selftest: all assertions passed (connection error matrix, no-address-echo, address filtering/ranking, P2-1 target allowlist)',
  );
}

void main();
