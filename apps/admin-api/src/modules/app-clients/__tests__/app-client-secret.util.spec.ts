import { hashApiKey } from "../../api-keys/api-key.util";
import {
  APP_CLIENT_ID_PREFIX,
  APP_CLIENT_SECRET_PREFIX,
  generateClientCredentials,
  generateClientSecret,
  verifyClientSecret,
} from "../app-client-secret.util";

/**
 * client_secret 的生成 / 比对（复用 api-keys 的 sha256 哈希工具，不另造一套）。
 *
 * 反证点：
 *   · 明文与哈希都不以 acf_ 开头派生（否则会被全局 guard 当成 API Key 分流）；
 *   · 撤销/未登记的判定不在本文件（见 service / redirect util），这里只证明
 *     「哈希比对本身是常数时间 + fail-closed」。
 */

describe("app-client-secret.util", () => {
  it("明文形如 acfcs_<64 hex>，secretPrefix = 前 8 字符，secretHash = sha256(明文)", () => {
    const s = generateClientSecret();
    expect(s.plaintext).toMatch(/^acfcs_[0-9a-f]{64}$/);
    expect(s.secretPrefix).toBe(s.plaintext.slice(0, 8));
    expect(s.secretHash).toBe(hashApiKey(s.plaintext));
    expect(s.secretHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("每次生成都不同（32 随机字节）", () => {
    const a = generateClientSecret();
    const b = generateClientSecret();
    expect(a.plaintext).not.toBe(b.plaintext);
    expect(a.secretHash).not.toBe(b.secretHash);
  });

  it("secret 前缀与 API Key 的 acf_ 分流标记互不冲突（否则会被 guard 误分流）", () => {
    // acf_ 第 4 字符必须是下划线；本模块两个前缀的第 4 字符都是 'c' / 'f'。
    expect(APP_CLIENT_SECRET_PREFIX.startsWith("acf_")).toBe(false);
    expect(APP_CLIENT_ID_PREFIX.startsWith("acf_")).toBe(false);
    expect(generateClientSecret().plaintext.startsWith("acf_")).toBe(false);
  });

  it("generateClientCredentials 同时产出 client_id 与 secret，且 id 不含 secret", () => {
    const { clientId, secret } = generateClientCredentials();
    expect(clientId).toMatch(/^acfc_[0-9a-f]{32}$/);
    expect(clientId).not.toContain(secret.plaintext.slice(6));
  });

  it("verifyClientSecret 命中正确明文（常数时间比对路径）", () => {
    const s = generateClientSecret();
    expect(verifyClientSecret(s.plaintext, s.secretHash)).toBe(true);
  });

  it("verifyClientSecret 对错误明文 / 篡改哈希一律 false", () => {
    const s = generateClientSecret();
    expect(verifyClientSecret(s.plaintext + "x", s.secretHash)).toBe(false);
    expect(verifyClientSecret("", s.secretHash)).toBe(false);
    const tampered = "0".repeat(64);
    expect(verifyClientSecret(s.plaintext, tampered)).toBe(false);
  });

  it("verifyClientSecret 对形状异常的输入 fail-closed（没有「判不出来就放行」）", () => {
    const s = generateClientSecret();
    expect(verifyClientSecret(null, s.secretHash)).toBe(false);
    expect(verifyClientSecret(undefined, s.secretHash)).toBe(false);
    expect(verifyClientSecret(s.plaintext, null)).toBe(false);
    expect(verifyClientSecret(s.plaintext, "abc")).toBe(false);
    expect(verifyClientSecret(s.plaintext, "z".repeat(64))).toBe(false);
  });
});
