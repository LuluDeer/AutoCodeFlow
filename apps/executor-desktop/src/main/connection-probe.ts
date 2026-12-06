/**
 * P2-1：`config:test-connection` 的实际探测实现（从 ipc-handlers.ts 外提）。
 *
 * 旧实现只校验协议就 `http.get(url/api/health)`，于是被注入的渲染层可以拿它
 * 当**内网/端口扫描器**（`testConnection("http://169.254.169.254")` 等），
 * 虽然 R89 已做到「不回显 err.message（解析后的地址）」，但发起能力本身就是
 * 一个 SSRF 式的侧信道（连得上/超时/状态码）。
 *
 * 现在的目标判定见 security-policy.evaluateConnectionTestUrl：
 *   · 与**已保存** adminApiUrl 同 origin ⇒ 放行（正常部署形态允许私网/localhost）；
 *   · 其它目标 ⇒ 只允许公网字面量主机；DNS 域名在发请求前 lookup，任一解析
 *     地址落在 loopback/私网/link-local/元数据段即拒绝。
 *
 * 仍保留 R89 的「不回声 err.message」：只回稳定的错误码文案，绝不把解析后的
 * 地址带回渲染层。DNS 预检与真正 connect 之间存在 TOCTOU（DNS rebinding），
 * 本通道是「用户点测试」的诊断面，不是网络边界；残余风险记录在此。
 *
 * 本模块不 import electron，可被裸 Node selftest 直接驱动。
 */

import { promises as dnsPromises } from 'dns';
import * as http from 'http';
import * as https from 'https';
import { isIP } from 'net';

import {
  describeConnectionError,
  describeConnectionMessage,
} from './network-util';
import {
  evaluateConnectionTestUrl,
  isPrivateOrLocalHost,
} from './security-policy';
import type { UiLocale } from './ui-language';

export interface TestConnectionResult {
  ok: boolean;
  message: string;
}

function blockedTargetMessage(locale: UiLocale): string {
  return locale === 'en'
    ? 'Connection test blocked: target is a private / loopback / link-local / metadata address'
    : '已拒绝连接测试：目标为私网/回环/链路本地/元数据地址';
}

function healthPathFor(url: URL): string {
  const basePath = url.pathname.replace(/\/+$/, '');
  return `${basePath}/api/health`;
}

/**
 * 测试一个中台地址的 `/api/health`。
 *
 * @param url              渲染层/向导当前草稿里的地址（可能尚未保存）
 * @param savedAdminApiUrl 已落盘的 adminApiUrl（用于豁免正常私网部署）
 * @param locale           界面语言（错误文案双语）
 */
export async function testAdminApiConnection(
  url: string,
  savedAdminApiUrl: string | undefined,
  locale: UiLocale = 'zh',
): Promise<TestConnectionResult> {
  const verdict = evaluateConnectionTestUrl(url, savedAdminApiUrl);
  if (!verdict.allowed) {
    if (verdict.reason === 'private-target') {
      return { ok: false, message: blockedTargetMessage(locale) };
    }
    if (verdict.reason === 'unsupported-protocol') {
      return {
        ok: false,
        message: describeConnectionMessage(
          { kind: 'unsupportedProtocol', protocol: verdict.protocol ?? '' },
          locale,
        ),
      };
    }
    return {
      ok: false,
      message:
        locale === 'en'
          ? 'Invalid URL: must be an absolute http(s) URL'
          : '无效的 URL：必须是绝对 http(s) 地址',
    };
  }

  const target = verdict.url;
  // WHATWG URL 的 hostname 对 IPv6 字面量保留方括号；http.get 与 isIP 都
  // 需要裸地址（否则 `[::1]` 会被当成域名解析失败）。
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  // 未保存的域名目标：先解析，任何私网/本地地址一律拒绝（字面量 IP 已在
  // evaluateConnectionTestUrl 里按分类拦过；这里只补 DNS 域名这一层）。
  if (!verdict.savedOrigin && isIP(hostname) === 0) {
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await dnsPromises.lookup(hostname, { all: true, verbatim: true });
    } catch (err: unknown) {
      return {
        ok: false,
        message: describeConnectionError((err as NodeJS.ErrnoException).code, locale),
      };
    }
    if (addresses.some((addr) => isPrivateOrLocalHost(addr.address))) {
      return { ok: false, message: blockedTargetMessage(locale) };
    }
  }

  const isHttps = target.protocol === 'https:';
  const transport = (isHttps ? https : http) as typeof http;
  return new Promise<TestConnectionResult>((resolve) => {
    const req = transport.get(
      {
        hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: healthPathFor(target),
        timeout: 5_000,
      },
      (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve({
            ok: true,
            message: describeConnectionMessage(
              { kind: 'ok', statusCode: res.statusCode },
              locale,
            ),
          });
        } else {
          resolve({
            ok: false,
            message: describeConnectionMessage(
              { kind: 'httpStatus', statusCode: res.statusCode },
              locale,
            ),
          });
        }
      },
    );
    // R89：只回**稳定的错误码文案**，不回显 err.message —— Node 的消息里带解析后的地址
    // （`connect ECONNREFUSED 192.168.1.5:3105`），等于把这条通道变成 DNS/内网探测器。
    req.on('error', (err) =>
      resolve({
        ok: false,
        message: describeConnectionError((err as NodeJS.ErrnoException).code, locale),
      }),
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({
        ok: false,
        message: describeConnectionMessage({ kind: 'timeout' }, locale),
      });
    });
  });
}
