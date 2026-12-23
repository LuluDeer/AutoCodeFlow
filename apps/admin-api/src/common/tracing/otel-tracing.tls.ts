/**
 * R36 platform-otlp-tls：OTLP/HTTP exporter 的 TLS/mTLS 文件材料加载器。
 *
 * 契约（只有这三个 OTel 标准通用变量，无别名、无自定义 `_TLS_*`）：
 * - `OTEL_EXPORTER_OTLP_CERTIFICATE` → 自定义 CA 文件（PEM）→ https.Agent `ca`；
 * - `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` → 客户端证书（PEM）→ `cert`；
 * - `OTEL_EXPORTER_OTLP_CLIENT_KEY` → 客户端私钥（PEM）→ `key`。
 *
 * 语义：
 * - 只有配置了对应路径才读文件（UTF-8）；未配置 = 零读取、零告警。
 * - 文件不存在/读失败/为空/不是有效 PEM → 明确告警 + **不把坏材料传给
 *   agent**（fail-safe）。此时仍保留 Node 默认 TLS 校验（rejectUnauthorized
 *   恒为 true，不提供跳过开关）。
 * - 客户端证书与私钥必须**成对**：只配其一 → 告警并忽略两者，绝不启用半套 mTLS。
 * - 告警只含 env 名 / 路径 / errno 码，绝不包含文件内容或私钥；material
 *   只交给 runtime 构造 https.Agent，不进日志。
 * - 材料校验：CA 用 `X509Certificate` 验可解析（支持多证书链）；客户端证书
 *   同样验证书，私钥用 `createPrivateKey` 验可解析，并用 `createSecureContext`
 *   验证 cert/key 配对。任何校验失败都只告警并丢弃该材料。
 *
 * 本模块不 import 任何 `@opentelemetry/*`，可被单测直接调用（reader 可注入）。
 */
import { X509Certificate, createPrivateKey } from "crypto";
import { readFileSync } from "fs";
import { createSecureContext } from "tls";

/** 三个公开环境变量名（也是告警文案里唯一出现的配置键）。 */
export const OTEL_TLS_CERTIFICATE_ENV = "OTEL_EXPORTER_OTLP_CERTIFICATE";
export const OTEL_TLS_CLIENT_CERTIFICATE_ENV =
  "OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE";
export const OTEL_TLS_CLIENT_KEY_ENV = "OTEL_EXPORTER_OTLP_CLIENT_KEY";

export interface OtlpTlsPaths {
  /** CA 文件路径（OTEL_EXPORTER_OTLP_CERTIFICATE）。 */
  certificatePath?: string;
  /** 客户端证书路径（OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE）。 */
  clientCertificatePath?: string;
  /** 客户端私钥路径（OTEL_EXPORTER_OTLP_CLIENT_KEY）。 */
  clientKeyPath?: string;
}

export interface OtlpTlsMaterial {
  ca?: string;
  cert?: string;
  key?: string;
}

export interface OtlpTlsResolution {
  /**
   * 至少配置了一个非空 TLS 路径。true 时 runtime 必须显式传 httpAgentOptions
   * （即使 material 为空），以覆盖 exporter SDK 自己读 env 的 fallback——
   * 否则 SDK 会绕过本模块的成对校验，把半套 cert/key 直接传给 agent。
   */
  configured: boolean;
  /** 仅包含读取且校验通过的材料；调用方不得打印。 */
  material: OtlpTlsMaterial;
  /** 可安全写日志的告警（不含任何文件内容）。 */
  warnings: string[];
}

/** 文件读取接缝：默认 UTF-8 读盘；单测可注入假 reader 验证不读/读失败。 */
export type OtlpTlsFileReader = (filePath: string) => string;

function defaultReadFile(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

function trimToUndefined(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed || undefined;
}

function errnoCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
  }
  return "unknown";
}

function isValidCertificatePem(text: string): boolean {
  try {
    // X509Certificate 支持单证书与证书链；无效 PEM/ASN.1 会 throw。
    new X509Certificate(text);
    return true;
  } catch {
    return false;
  }
}

function isValidPrivateKeyPem(text: string): boolean {
  try {
    createPrivateKey(text);
    return true;
  } catch {
    return false;
  }
}

function isMatchingCertificateAndKey(cert: string, key: string): boolean {
  try {
    createSecureContext({ cert, key });
    return true;
  } catch {
    return false;
  }
}

/**
 * 读一个 PEM 文件；失败/为空时 push 一条只含 env 名、路径与 errno 的告警并
 * 返回 undefined。`consequence` 是给运维的处置说明（同样为静态文案）。
 */
function readPem(
  envName: string,
  filePath: string,
  reader: OtlpTlsFileReader,
  consequence: string,
  warnings: string[],
): string | undefined {
  let text: string;
  try {
    text = reader(filePath);
  } catch (error) {
    warnings.push(
      `${envName} 指定的文件读取失败（${errnoCode(error)}）：${filePath}；${consequence}`,
    );
    return undefined;
  }
  if (typeof text !== "string" || text.trim() === "") {
    warnings.push(`${envName} 指定的文件为空：${filePath}；${consequence}`);
    return undefined;
  }
  return text;
}

/**
 * 解析 TLS 路径 → 可交给 https.Agent 的 `ca`/`cert`/`key` 材料 + 告警。
 *
 * 纯同步、无 OTel 依赖；默认只在路径非空时读盘。reader 可注入（单测）。
 */
export function resolveOtlpTlsMaterial(
  paths: OtlpTlsPaths,
  reader: OtlpTlsFileReader = defaultReadFile,
): OtlpTlsResolution {
  const caPath = trimToUndefined(paths.certificatePath);
  const clientCertPath = trimToUndefined(paths.clientCertificatePath);
  const clientKeyPath = trimToUndefined(paths.clientKeyPath);
  const configured = Boolean(caPath || clientCertPath || clientKeyPath);
  const material: OtlpTlsMaterial = {};
  const warnings: string[] = [];

  if (!configured) {
    return { configured: false, material, warnings };
  }

  const caConsequence = "已忽略该 CA 材料，继续使用系统默认 CA 校验";
  if (caPath) {
    const ca = readPem(
      OTEL_TLS_CERTIFICATE_ENV,
      caPath,
      reader,
      caConsequence,
      warnings,
    );
    if (ca !== undefined) {
      if (isValidCertificatePem(ca)) {
        material.ca = ca;
      } else {
        warnings.push(
          `${OTEL_TLS_CERTIFICATE_ENV} 指定的文件不是有效 PEM 证书：${caPath}；${caConsequence}`,
        );
      }
    }
  }

  const clientConsequence = "已忽略客户端证书/私钥，不启用 mTLS";
  if (clientCertPath && !clientKeyPath) {
    warnings.push(
      `${OTEL_TLS_CLIENT_CERTIFICATE_ENV} 与 ${OTEL_TLS_CLIENT_KEY_ENV} 必须成对配置（缺少 ${OTEL_TLS_CLIENT_KEY_ENV}）：${clientConsequence}`,
    );
  } else if (clientKeyPath && !clientCertPath) {
    warnings.push(
      `${OTEL_TLS_CLIENT_CERTIFICATE_ENV} 与 ${OTEL_TLS_CLIENT_KEY_ENV} 必须成对配置（缺少 ${OTEL_TLS_CLIENT_CERTIFICATE_ENV}）：${clientConsequence}`,
    );
  } else if (clientCertPath && clientKeyPath) {
    const cert = readPem(
      OTEL_TLS_CLIENT_CERTIFICATE_ENV,
      clientCertPath,
      reader,
      clientConsequence,
      warnings,
    );
    const key = readPem(
      OTEL_TLS_CLIENT_KEY_ENV,
      clientKeyPath,
      reader,
      clientConsequence,
      warnings,
    );
    if (cert !== undefined && key !== undefined) {
      if (!isValidCertificatePem(cert)) {
        warnings.push(
          `${OTEL_TLS_CLIENT_CERTIFICATE_ENV} 指定的文件不是有效 PEM 证书：${clientCertPath}；${clientConsequence}`,
        );
      } else if (!isValidPrivateKeyPem(key)) {
        warnings.push(
          `${OTEL_TLS_CLIENT_KEY_ENV} 指定的文件不是有效 PEM 私钥：${clientKeyPath}；${clientConsequence}`,
        );
      } else if (!isMatchingCertificateAndKey(cert, key)) {
        warnings.push(
          `${OTEL_TLS_CLIENT_CERTIFICATE_ENV} 与 ${OTEL_TLS_CLIENT_KEY_ENV} 的证书/私钥不匹配：${clientConsequence}`,
        );
      } else {
        material.cert = cert;
        material.key = key;
      }
    }
  }

  return { configured, material, warnings };
}
