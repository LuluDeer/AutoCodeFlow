import { BadRequestException } from "@nestjs/common";
import {
  validateMcpServerUrl,
  validateStaticHeaders,
} from "../mcp-client.ssrf.util";

/**
 * R40-W2：入站 MCP URL / 静态头的出站安全判定单测。
 *
 * 验收级别：单测（纯函数 + IP 字面量，不打真实 DNS）。断言：
 *   · 云元数据段任何开关状态恒拒；
 *   · 回环 / 私网段默认拒，allowPrivateNetwork=true 时解锁；
 *   · 非 http/https、内嵌凭据、畸形 URL 拒；
 *   · 静态头禁 Authorization/Cookie/Host，键名形态受限。
 *
 * 断言口径：`AppError` 构造时原型按状态码挂到 NestJS 内置异常类（见 app-error.ts），
 * 故 `instanceof AppError` 不成立——异步路径按 `errorCode` 匹配；同步路径对应 400，
 * 按 `BadRequestException` 匹配。
 */

const META = "http://169.254.169.254/latest/meta-data/";

describe("validateMcpServerUrl", () => {
  it("放行公网 IP 字面量（http/https）", async () => {
    await expect(
      validateMcpServerUrl("https://203.0.113.10/mcp", false),
    ).resolves.toBeInstanceOf(URL);
  });

  it("默认拒绝回环地址（127.0.0.0/8）", async () => {
    await expect(
      validateMcpServerUrl("http://127.0.0.1:9000/mcp", false),
    ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_HOST_DENIED" });
  });

  it("allowPrivateNetwork=true 时放行回环地址", async () => {
    await expect(
      validateMcpServerUrl("http://127.0.0.1:9000/mcp", true),
    ).resolves.toBeInstanceOf(URL);
  });

  it("默认拒绝 localhost 主机名；开关开启时放行", async () => {
    await expect(
      validateMcpServerUrl("http://localhost:9000", false),
    ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_HOST_DENIED" });
    await expect(
      validateMcpServerUrl("http://localhost:9000", true),
    ).resolves.toBeInstanceOf(URL);
  });

  it("云元数据地址在任何开关状态下恒拒", async () => {
    await expect(validateMcpServerUrl(META, false)).rejects.toMatchObject({
      errorCode: "MCP_CLIENT_HOST_DENIED",
    });
    await expect(validateMcpServerUrl(META, true)).rejects.toMatchObject({
      errorCode: "MCP_CLIENT_HOST_DENIED",
    });
  });

  it("默认拒绝私网段（10/8、172.16/12、192.168/16）", async () => {
    for (const url of [
      "http://10.0.0.5/mcp",
      "http://172.16.3.4/mcp",
      "http://192.168.1.20/mcp",
    ]) {
      await expect(validateMcpServerUrl(url, false)).rejects.toMatchObject({
        errorCode: "MCP_CLIENT_HOST_DENIED",
      });
    }
  });

  it("allowPrivateNetwork=true 时放行私网段", async () => {
    for (const url of [
      "http://10.0.0.5/mcp",
      "http://172.16.3.4/mcp",
      "http://192.168.1.20/mcp",
    ]) {
      await expect(validateMcpServerUrl(url, true)).resolves.toBeInstanceOf(
        URL,
      );
    }
  });

  it("拒绝非 http/https 协议", async () => {
    await expect(
      validateMcpServerUrl("ftp://203.0.113.10/mcp", false),
    ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_PROTOCOL_NOT_HTTP" });
  });

  it("拒绝 URL 内嵌凭据（userinfo）", async () => {
    await expect(
      validateMcpServerUrl("http://user:secret@203.0.113.10/mcp", false),
    ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_CREDENTIALS_IN_URL" });
  });

  it("拒绝畸形 URL", async () => {
    await expect(
      validateMcpServerUrl("not a url", false),
    ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_URL_INVALID" });
  });
});

describe("validateStaticHeaders", () => {
  it("放行合法的非敏感静态头（键归一化小写）", () => {
    const out = validateStaticHeaders({ "X-Trace-Id": "abc-123" });
    expect(out).toEqual({ "x-trace-id": "abc-123" });
  });

  it("拒绝 Authorization / Cookie / Host 键", () => {
    for (const key of ["Authorization", "Cookie", "Host"]) {
      expect(() => validateStaticHeaders({ [key]: "x" })).toThrow(
        BadRequestException,
      );
    }
  });

  it("拒绝畸形键名与非字符串值", () => {
    expect(() => validateStaticHeaders({ "Bad Header": "x" })).toThrow(
      BadRequestException,
    );
    expect(() => validateStaticHeaders({ "X-Num": 123 })).toThrow(
      BadRequestException,
    );
  });

  it("省略时返回空对象", () => {
    expect(validateStaticHeaders(undefined)).toEqual({});
  });
});
