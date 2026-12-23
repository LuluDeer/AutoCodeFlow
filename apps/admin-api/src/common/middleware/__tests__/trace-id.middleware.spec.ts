import { TraceIdMiddleware } from "../trace-id.middleware";
import { getRequestTraceId } from "../../tracing/request-trace.context";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeRes(): { res: any; setHeader: jest.Mock } {
  const setHeader = jest.fn();
  return { res: { setHeader }, setHeader };
}

describe("TraceIdMiddleware（F4 请求级 ALS）", () => {
  it("入站 X-Trace-Id 原样沿用：req.traceId / 响应头 / next 内 ALS 一致", () => {
    const req: any = { headers: { "x-trace-id": "client-trace-001" } };
    const { res, setHeader } = makeRes();
    let seenInNext: string | undefined;
    const next = jest.fn(() => {
      seenInNext = getRequestTraceId();
    });

    new TraceIdMiddleware().use(req, res, next);

    expect(req.traceId).toBe("client-trace-001");
    expect(setHeader).toHaveBeenCalledWith("X-Trace-Id", "client-trace-001");
    expect(next).toHaveBeenCalledTimes(1);
    expect(seenInNext).toBe("client-trace-001");
    expect(getRequestTraceId()).toBeUndefined();
  });

  it("无入站头时生成 UUID 并回显，next 内 ALS 读到同一值", () => {
    const req: any = { headers: {} };
    const { res, setHeader } = makeRes();
    let seenInNext: string | undefined;

    new TraceIdMiddleware().use(req, res, () => {
      seenInNext = getRequestTraceId();
    });

    expect(req.traceId).toMatch(UUID_RE);
    expect(setHeader).toHaveBeenCalledWith("X-Trace-Id", req.traceId);
    expect(seenInNext).toBe(req.traceId);
    expect(getRequestTraceId()).toBeUndefined();
  });

  it("next 内启动的异步链仍能读到同一 traceId，请求外为 undefined", async () => {
    const req: any = { headers: { "x-trace-id": "client-async" } };
    const { res } = makeRes();
    let seenAfterAwait: string | undefined;

    await new Promise<void>((resolve, reject) => {
      new TraceIdMiddleware().use(req, res, () => {
        setImmediate(async () => {
          try {
            await Promise.resolve();
            seenAfterAwait = getRequestTraceId();
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
    });

    expect(seenAfterAwait).toBe("client-async");
    expect(getRequestTraceId()).toBeUndefined();
  });

  it("并发请求的 ALS 上下文彼此隔离", async () => {
    const run = (traceId: string) =>
      new Promise<string | undefined>((resolve) => {
        const req: any = { headers: { "x-trace-id": traceId } };
        const { res } = makeRes();
        new TraceIdMiddleware().use(req, res, () => {
          setImmediate(() => resolve(getRequestTraceId()));
        });
      });

    const [a, b] = await Promise.all([run("req-A"), run("req-B")]);
    expect(a).toBe("req-A");
    expect(b).toBe("req-B");
  });
});
