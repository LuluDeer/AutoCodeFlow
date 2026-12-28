import { PassThrough, Readable } from "node:stream";
import axios from "axios";
import * as http from "../../../../common/utils/safe-http.util";
import {
  KB_INGEST_MAX_BYTES as maxBytes,
  KB_INGEST_TIMEOUT_MS as timeout,
  KbIngestFetcher,
} from "../kb-ingest.fetcher";

describe("KbIngestFetcher.fetch", () => {
  const url = "https://docs.example.test/guide";
  const fetcher = new KbIngestFetcher();
  const get = jest.spyOn(axios, "get");
  const pin = jest.spyOn(http, "assertAndPinHttpUrl");

  beforeEach(() => {
    get.mockReset();
    pin.mockResolvedValue({ url: new URL(url), pinnedIp: "", pinned: false });
  });
  afterEach(() => jest.useRealTimers());
  afterAll(() => jest.restoreAllMocks());

  function reply(
    data: Readable,
    headers: Record<string, string | string[]> = {},
  ) {
    get.mockResolvedValueOnce({ data, headers });
    return fetcher.fetch(url);
  }

  it("按字节拼接跨块 UTF-8，缺省类型为 null，仅接受 2xx", async () => {
    const bytes = Buffer.from("中文");
    const data = Readable.from([bytes.subarray(0, 2), bytes.subarray(2), "!"]);
    await expect(reply(data)).resolves.toEqual({
      url,
      text: "中文!",
      bytes: 7,
      contentType: null,
    });
    const [target, config] = get.mock.calls[0];
    expect(target).toBe(url);
    expect(config).toMatchObject({ timeout, responseType: "stream" });
    expect(
      [199, 200, 299, 300].map((s) => config?.validateStatus?.(s)),
    ).toEqual([false, true, true, false]);
  });

  it.each([
    ['application/xhtml+xml; charset="GBK"', Buffer.from([0xd6, 0xd0]), "中"],
    ["text/html; charset=unknown-encoding", Buffer.from("文"), "文"],
    ["TEXT/HTML", Buffer.from("正文"), "正文"],
  ] as const)("取首个类型头并解码 %s", async (contentType, body, text) => {
    const page = reply(Readable.from([body]), {
      "content-type": [contentType, "text/plain"],
    });
    const bytes = body.length;
    await expect(page).resolves.toEqual({ url, contentType, bytes, text });
  });

  it("非网页内容立即关闭，错误只带媒体类型", async () => {
    const data = new PassThrough();
    await expect(
      reply(data, { "content-type": "text/plain; charset=utf-8" }),
    ).rejects.toMatchObject({
      errorCode: "KB_INGEST_UNSUPPORTED_CONTENT",
      params: { detail: "CONTENT_TYPE_text/plain" },
    });
    expect(data.destroyed).toBe(true);
  });

  it("声明长度和实际长度恰等于上限时保留整页", async () => {
    const data = Readable.from([Buffer.alloc(maxBytes, 97)]);
    const page = await reply(data, { "content-length": String(maxBytes) });
    expect(page.bytes).toBe(maxBytes);
    expect(page.text).toHaveLength(maxBytes);
  });

  it.each([
    [String(maxBytes + 1), () => new PassThrough()],
    ["unknown", () => Readable.from([Buffer.alloc(maxBytes - 1), "中"])],
  ] as const)(
    "拒绝声明或累计字节超限并销毁流（长度头 %s）",
    async (length, create) => {
      const data = create();
      await expect(
        reply(data, { "content-length": length }),
      ).rejects.toMatchObject({
        errorCode: "KB_INGEST_TOO_LARGE",
        params: { maxBytes },
      });
      expect(data.destroyed).toBe(true);
    },
  );

  it("响应头已到但正文没有结束时按总超时关闭流", async () => {
    jest.useFakeTimers();
    const data = new PassThrough();
    const failure = expect(reply(data)).rejects.toMatchObject({
      errorCode: "KB_INGEST_FETCH_FAILED",
      params: { url, detail: `TIMEOUT_${timeout}MS` },
    });
    await jest.advanceTimersByTimeAsync(timeout - 1);
    expect(data.destroyed).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await failure;
    expect(data.destroyed).toBe(true);
  });

  it("正文读失败保留传输错误码", async () => {
    const error = Object.assign(new Error("read"), {
      errorCode: "READ_FAILED",
    });
    const data = new Readable({
      read() {
        this.destroy(error);
      },
    });
    await expect(reply(data)).rejects.toMatchObject({
      errorCode: "KB_INGEST_FETCH_FAILED",
      params: { url, detail: "READ_FAILED" },
    });
  });

  it.each([
    [{ errorCode: "SSRF_URL_INVALID" }, "SSRF_URL_INVALID"],
    [new Error("invalid URL"), "SSRF_REJECTED"],
  ] as const)("前置校验失败时不请求页面：%j", async (error, detail) => {
    pin.mockRejectedValueOnce(error);
    await expect(fetcher.fetch(url)).rejects.toMatchObject({
      errorCode: "KB_INGEST_INVALID_URL",
      params: { url, detail },
    });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    [{ response: { status: 302 } }, "HTTP_302_REDIRECT_REFUSED"],
    [{ response: { status: 503 } }, "HTTP_503"],
    [{ errorCode: "ETIMEDOUT" }, `TIMEOUT_${timeout}MS`],
    [new Error("request timeout"), `TIMEOUT_${timeout}MS`],
    [new Error("disconnected"), "NETWORK_ERROR"],
  ] as const)("传输异常归类：%j → %s", async (error, detail) => {
    get.mockRejectedValueOnce(error);
    await expect(fetcher.fetch(url)).rejects.toMatchObject({
      errorCode: "KB_INGEST_FETCH_FAILED",
      params: { url, detail },
    });
  });
});
