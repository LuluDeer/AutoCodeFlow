import { EventEmitter, getEventListeners } from "node:events";
import type { Response } from "express";
import { TaskController } from "../task.controller";
import type { TaskService } from "../task.service";

const checkpoint = () => new Promise<void>((resolve) => setImmediate(resolve));

const NO_LISTENERS = { close: 0, drain: 0, error: 0, abort: 0 };

type Outcome =
  | { kind: "pending" }
  | { kind: "fulfilled" }
  | { kind: "rejected"; error: unknown };

function startExport({
  alreadyEnded = false,
}: { alreadyEnded?: boolean } = {}) {
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: alreadyEnded,
    setHeader: jest.fn(),
    write: jest.fn((_chunk: string) => true).mockReturnValueOnce(false),
    end: jest.fn(() => {
      res.writableEnded = true;
    }),
  });
  const fetchNextPage = jest.fn(() => "row\n");
  let signal: AbortSignal | undefined;
  const streamExecutionsCsv: TaskService["streamExecutionsCsv"] = async (
    _filters,
    write,
    options,
  ) => {
    signal = options?.signal;
    await write("header\n");
    if (signal?.aborted) return { rows: 0, truncated: false };
    await write(fetchNextPage());
    return { rows: 1, truncated: false };
  };
  const controller = new TaskController(
    { streamExecutionsCsv } as TaskService,
    {} as never,
    {} as never,
  );
  let outcome: Outcome = { kind: "pending" };
  void controller.exportExecutions({}, res as unknown as Response).then(
    () => {
      outcome = { kind: "fulfilled" };
    },
    (error: unknown) => {
      outcome = { kind: "rejected", error };
    },
  );
  return {
    res,
    fetchNextPage,
    get signal() {
      return signal;
    },
    get outcome() {
      return outcome;
    },
    listenerCounts: () => ({
      close: res.listenerCount("close"),
      drain: res.listenerCount("drain"),
      error: res.listenerCount("error"),
      abort: signal ? getEventListeners(signal, "abort").length : 0,
    }),
    async cleanup() {
      // Only rescue a broken waiter after the assertions; awaiting the handler
      // itself here would turn a regression into a Jest timeout.
      if (res.listenerCount("drain")) res.emit("drain");
      await checkpoint();
      res.removeAllListeners();
    },
  };
}

describe("TaskController — execution CSV response lifecycle", () => {
  it("settles on close without drain, stops fetching, and skips end on a destroyed response", async () => {
    const run = startExport();
    try {
      await checkpoint();
      expect(run.res.write.mock.calls).toEqual([["header\n"]]);
      expect(run.fetchNextPage).not.toHaveBeenCalled();
      expect(run.outcome).toEqual({ kind: "pending" });
      expect(run.signal?.aborted).toBe(false);

      run.res.destroyed = true;
      run.res.emit("close");
      await checkpoint();

      expect(run.signal?.aborted).toBe(true);
      expect(run.outcome).toEqual({ kind: "fulfilled" });
      expect(run.fetchNextPage).not.toHaveBeenCalled();
      expect(run.res.write.mock.calls).toEqual([["header\n"]]);
      expect(run.res.end).not.toHaveBeenCalled();
      expect(run.listenerCounts()).toEqual(NO_LISTENERS);
    } finally {
      await run.cleanup();
    }
  });

  it("does not fetch before drain, then writes the next chunk once and ends", async () => {
    const run = startExport();
    try {
      await checkpoint();
      expect(run.res.write.mock.calls).toEqual([["header\n"]]);
      expect(run.fetchNextPage).not.toHaveBeenCalled();
      expect(run.res.end).not.toHaveBeenCalled();
      expect(run.outcome).toEqual({ kind: "pending" });

      run.res.emit("drain");
      await checkpoint();

      expect(run.outcome).toEqual({ kind: "fulfilled" });
      expect(run.fetchNextPage).toHaveBeenCalledTimes(1);
      expect(run.res.write.mock.calls).toEqual([["header\n"], ["row\n"]]);
      expect(run.res.end).toHaveBeenCalledTimes(1);
      expect(run.listenerCounts()).toEqual(NO_LISTENERS);
    } finally {
      await run.cleanup();
    }
  });

  it.each([false, true])(
    "rejects with the original response error (end throws: %s)",
    async (endThrows) => {
      const run = startExport();
      const writeError = new Error("write failed while waiting for drain");
      if (endThrows) {
        run.res.end.mockImplementationOnce(() => {
          throw new Error("secondary error while ending response");
        });
      }
      try {
        await checkpoint();
        expect(run.outcome).toEqual({ kind: "pending" });
        expect(run.res.listenerCount("error")).toBeGreaterThan(0);

        run.res.emit("error", writeError);
        await checkpoint();

        const outcome = run.outcome;
        expect(outcome.kind).toBe("rejected");
        expect(outcome.kind === "rejected" ? outcome.error : undefined).toBe(
          writeError,
        );
        expect(run.fetchNextPage).not.toHaveBeenCalled();
        expect(run.res.write.mock.calls).toEqual([["header\n"]]);
        expect(run.res.end).toHaveBeenCalledTimes(1);
        expect(run.listenerCounts()).toEqual(NO_LISTENERS);
      } finally {
        await run.cleanup();
      }
    },
  );

  it("does not write or end again when the response already ended", async () => {
    const run = startExport({ alreadyEnded: true });
    try {
      await checkpoint();
      expect(run.outcome).toEqual({ kind: "fulfilled" });
      expect(run.res.write).not.toHaveBeenCalled();
      expect(run.res.end).not.toHaveBeenCalled();
      expect(run.listenerCounts()).toEqual(NO_LISTENERS);
    } finally {
      await run.cleanup();
    }
  });
});
