import { Injectable } from "@nestjs/common";
import axios from "axios";
import type { Readable } from "node:stream";

import { AppError } from "../../../common/errors/app-error";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
  stripUserinfo,
} from "../../../common/utils/safe-http.util";

/** 响应体字节上限（2MB）。 */
export const KB_INGEST_MAX_BYTES = 2 * 1024 * 1024;

/** 单次抓取总超时（10s，含响应体读取）。 */
export const KB_INGEST_TIMEOUT_MS = 10_000;

/** 允许导入的内容类型（HTML / XHTML 家族）。 */
const HTML_CONTENT_TYPE = /^(?:text\/html|application\/xhtml\+xml)\b/i;

/**
 * 读稳定业务码。
 *
 * ⚠️ 不能用 `err instanceof AppError`：`AppError` 构造时按状态码把原型挂到
 * NestJS 内置异常类上（见 app-error.ts 的长注释），因此 `instanceof AppError`
 * 恒为 false。本仓跨边界的既有做法一律按 `errorCode` 字段识别。
 */
function codeOf(err: unknown): string | null {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "string" && code ? code : null;
}

/** 是否为本切片的业务码（KB_INGEST_*）。 */
function isIngestError(err: unknown): boolean {
  return (codeOf(err) ?? "").startsWith("KB_INGEST_");
}

/** 抓取结果。 */
export interface FetchedPage {
  /** 请求 URL（重定向被拒，故恒等于入参）。 */
  url: string;
  /** 响应头声明的 content-type（缺省 null）。 */
  contentType: string | null;
  /** 响应体字节数。 */
  bytes: number;
  /** 解码后的文本（按 charset 声明的编码，缺省 UTF-8）。 */
  text: string;
}

/** 只取响应头的标量值（axios 头可能是 string / string[] / undefined）。 */
function headerText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

/** 从 content-type 里取 charset（text/html; charset=GBK → gbk）。 */
function charsetOf(contentType: string | null): string | null {
  if (!contentType) return null;
  const m = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType);
  return m ? m[1].toLowerCase() : null;
}

/**
 * W6-7：网页抓取（知识库导入的唯一出站咽喉）。
 *
 * ## SSRF 姿态（复用 safe-http.util，不另写一份判定）
 *
 * 1. assertAndPinHttpUrl 解析 URL → 只允许 http/https → 拒绝内嵌凭据 → 对
 *    每个 DNS 答案跑统一拒绝表（private / loopback / link-local / CGNAT /
 *    reserved / 云元数据恒拒）→ 返回钉住了校验通过 IP 的目标。
 * 2. pinnedAxiosConfig 把该 IP 塞进 Agent 的 lookup：TCP/TLS 连的就是通过
 *    检查的那个地址，DNS rebinding 窗口关闭。
 * 3. maxRedirects: 0 —— 不跟任何重定向。否则首跳校验通过、二跳跳到内网，
 *    是 SSRF 最经典的绕过面。3xx 因此落进失败分支（HTTP_302_REDIRECT_REFUSED）。
 * 4. 超时 10s（响应头 + 响应体读取，手动看门狗兜住流式读取阶段）；
 *    响应体上限 2MB，在读流时逐块累计判定——先按 content-length 预判，
 *    缺失则在累计超限的第一块就销毁连接，不会把大文件读进内存再判。
 *
 * ## 错误映射（全部是可读且稳定的业务码，绝不冒泡 500）
 *
 * SSRF 拒绝 ⇒ KB_INGEST_INVALID_URL（400，附 safe-http 的稳定码作 detail）；
 * 超限 ⇒ KB_INGEST_TOO_LARGE（413）；非 HTML ⇒ KB_INGEST_UNSUPPORTED_CONTENT
 * （415）；其余网络 / 状态码 / 超时 ⇒ KB_INGEST_FETCH_FAILED（502）。
 */
@Injectable()
export class KbIngestFetcher {
  /** 抓取并解码一个页面；失败抛 AppError（已映射为稳定业务码）。 */
  async fetch(rawUrl: string): Promise<FetchedPage> {
    let pinned: Awaited<ReturnType<typeof assertAndPinHttpUrl>>;
    try {
      pinned = await assertAndPinHttpUrl(rawUrl);
    } catch (err: unknown) {
      // safe-http 抛 AppError（SSRF_URL_INVALID / SSRF_HOST_DENIED / …）：
      // 归一到本切片的 INVALID_URL，detail 保留原稳定码便于排障。
      throw new AppError("KB_INGEST_INVALID_URL", {
        url: stripUserinfo(rawUrl),
        detail: codeOf(err) ?? "SSRF_REJECTED",
      });
    }

    let res: Awaited<ReturnType<typeof axios.get<Readable>>>;
    try {
      res = await axios.get<Readable>(rawUrl, {
        timeout: KB_INGEST_TIMEOUT_MS,
        maxRedirects: 0,
        responseType: "stream",
        // 只有 2xx 视为成功：3xx（重定向）与 4xx/5xx 全部落进 catch。
        validateStatus: (s) => s >= 200 && s < 300,
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "user-agent": "AutoCodeFlow-KB-Ingest/1.0",
        },
        ...pinnedAxiosConfig(pinned),
      });
    } catch (err: unknown) {
      throw this.mapFetchError(err, rawUrl);
    }

    const contentType = headerText(res.headers?.["content-type"]);
    const stream = res.data;

    if (contentType && !HTML_CONTENT_TYPE.test(contentType)) {
      this.destroyQuietly(stream);
      throw new AppError("KB_INGEST_UNSUPPORTED_CONTENT", {
        detail: "CONTENT_TYPE_" + contentType.split(";")[0].trim(),
      });
    }

    const declared = Number(headerText(res.headers?.["content-length"]));
    if (Number.isFinite(declared) && declared > KB_INGEST_MAX_BYTES) {
      this.destroyQuietly(stream);
      throw new AppError("KB_INGEST_TOO_LARGE", {
        maxBytes: KB_INGEST_MAX_BYTES,
      });
    }

    const chunks: Buffer[] = [];
    let total = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        // 流式读取阶段的看门狗：axios 的 timeout 只兜到响应头，正文慢速滴灌
        // 会绕过它（慢速攻击 / 大文件），故这里再设一道总时长闸。
        const timer = setTimeout(() => {
          this.destroyQuietly(stream);
          reject(new Error("KB_INGEST_TIMEOUT"));
        }, KB_INGEST_TIMEOUT_MS);

        stream.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > KB_INGEST_MAX_BYTES) {
            clearTimeout(timer);
            this.destroyQuietly(stream);
            reject(
              new AppError("KB_INGEST_TOO_LARGE", {
                maxBytes: KB_INGEST_MAX_BYTES,
              }),
            );
            return;
          }
          chunks.push(buf);
        });
        stream.on("end", () => {
          clearTimeout(timer);
          resolve();
        });
        stream.on("error", (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    } catch (err: unknown) {
      // 本层已映射过的错误（TOO_LARGE / TIMEOUT）原样上抛，其余按传输层异常映射。
      if (isIngestError(err)) throw err;
      throw this.mapFetchError(err, rawUrl);
    }

    const body = Buffer.concat(chunks);
    return {
      url: rawUrl,
      contentType,
      bytes: body.byteLength,
      text: this.decode(body, charsetOf(contentType)),
    };
  }

  /**
   * 按声明编码解码；不认识的 charset 回落 UTF-8。
   * 中文站点常见 GBK / GB18030 —— Node 自带 full-icu，TextDecoder 可直接处理。
   */
  private decode(body: Buffer, charset: string | null): string {
    if (charset) {
      try {
        return new TextDecoder(charset, { fatal: false }).decode(body);
      } catch {
        // RangeError：未知编码标签 ⇒ 回落 UTF-8（不因编码标签失败而整单失败）。
      }
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(body);
  }

  /** 静默销毁流（已结束 / 已销毁时不抛）。 */
  private destroyQuietly(stream: Readable | undefined | null): void {
    try {
      stream?.destroy();
    } catch {
      // 销毁失败不影响上层已经决定的错误结论。
    }
  }

  /** 传输层异常 → 稳定业务码（超限 / 超时 / 状态码 / 网络）。 */
  private mapFetchError(err: unknown, rawUrl: string): AppError {
    const message = err instanceof Error ? err.message : String(err);
    const code = codeOf(err) ?? "";
    const safeUrl = stripUserinfo(rawUrl);

    if (message.includes("KB_INGEST_TOO_LARGE")) {
      return new AppError("KB_INGEST_TOO_LARGE", {
        maxBytes: KB_INGEST_MAX_BYTES,
      });
    }
    if (
      message.includes("KB_INGEST_TIMEOUT") ||
      code === "ECONNABORTED" ||
      code === "ETIMEDOUT" ||
      /timeout/i.test(message)
    ) {
      return new AppError("KB_INGEST_FETCH_FAILED", {
        url: safeUrl,
        detail: "TIMEOUT_" + KB_INGEST_TIMEOUT_MS + "MS",
      });
    }

    const httpStatus = (err as { response?: { status?: unknown } })?.response
      ?.status;
    if (typeof httpStatus === "number") {
      const suffix =
        httpStatus >= 300 && httpStatus < 400 ? "_REDIRECT_REFUSED" : "";
      return new AppError("KB_INGEST_FETCH_FAILED", {
        url: safeUrl,
        detail: "HTTP_" + httpStatus + suffix,
      });
    }
    return new AppError("KB_INGEST_FETCH_FAILED", {
      url: safeUrl,
      detail: code || "NETWORK_ERROR",
    });
  }
}
