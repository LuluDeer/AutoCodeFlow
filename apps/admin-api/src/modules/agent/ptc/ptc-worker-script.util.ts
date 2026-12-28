import type { ResourceLimits } from "node:worker_threads";

/**
 * Strict V8 memory limits applied to every ephemeral PTC sandbox worker thread
 * so untrusted batch scripts cannot exhaust the main NestJS process heap.
 */
export const PTC_WORKER_RESOURCE_LIMITS: Readonly<ResourceLimits> = {
  maxOldGenerationSizeMb: 64,
  maxYoungGenerationSizeMb: 16,
  codeRangeSizeMb: 16,
};

/**
 * Structured-clone input passed into the isolated PTC worker thread via
 * `workerData`. Contains primitives and string arrays only (zero functions or
 * host handles).
 */
export interface PtcWorkerInput {
  script: string;
  allowedToolNames: string[];
  maxInnerCalls: number;
  maxConsoleLines: number;
  maxConsoleBytes: number;
  maxOutputBytes: number;
  maxRawParseBytes: number;
  deadlineMs: number;
}

/** Messages posted from the isolated worker thread back to the host. */
export type PtcWorkerToHostMessage =
  | { type: "log"; line: string }
  | { type: "console_truncated" }
  | { type: "invoke"; id: number; toolName: string; argsJson: string }
  | {
      type: "done";
      ok: true;
      payload: string;
      rawBytes?: number;
      oversized?: boolean;
    }
  | {
      type: "done";
      ok: false;
      error: string;
      errorName?: string;
      errorCode?: string;
    };

/** Messages posted from the host to the isolated worker thread. */
export type PtcHostToWorkerMessage = {
  type: "tool_result";
  id: number;
  ok: boolean;
  payload: string;
};

/**
 * Self-contained CommonJS worker script executed inside an ephemeral
 * `node:worker_threads` `Worker` (`eval: true`).
 *
 * Security invariants:
 * 1. Runs completely off the main NestJS event loop under hard `resourceLimits`
 *    and is terminated via `worker.terminate()` on completion or timeout.
 * 2. Validates `script` as a standalone strict `AsyncFunctionBody` BEFORE
 *    entering the locked-down VM context so wrapper-breakout payloads (such as
 *    `}); return 1; (async()=>{`) fail cleanly as `SyntaxError` without
 *    executing a single instruction, then compiles the function inside the VM
 *    via `vm.compileFunction(..., ["tools", "console"], { parsingContext })`.
 * 3. Creates an isolated null-prototype `vm.Context` with
 *    `codeGeneration: { strings: false, wasm: false }` and
 *    `microtaskMode: "afterEvaluate"`.
 * 4. Exposes ZERO host-realm or worker-realm closures/objects inside the guest
 *    VM: `console.*`, `tools.*`, and Promise settlement run 100% as guest-realm
 *    functions that append primitive null-prototype records to a guest-realm
 *    outbox drained as a primitive JSON string after each microtask checkpoint.
 *    Consequently, even a crafted call-stack overflow inside `console.log` or
 *    `tools.*` can only ever throw a guest-realm `RangeError` and can NEVER
 *    reach a host-realm or worker-realm `Function` constructor.
 */
export const PTC_WORKER_EVAL_SCRIPT = `"use strict";
(function ptcWorkerMain() {
  const vm = require("node:vm");
  const { parentPort, workerData } = require("node:worker_threads");

  if (!parentPort || !workerData || typeof workerData !== "object") {
    process.exit(1);
    return;
  }

  const {
    script,
    allowedToolNames,
    maxInnerCalls,
    maxConsoleLines,
    maxConsoleBytes,
    maxOutputBytes,
    maxRawParseBytes,
    deadlineMs,
  } = workerData;

  let finished = false;
  let inFlightToHost = 0;
  // Allow at most maxInnerCalls + 1 in-flight invoke messages over MessagePort
  // so the (maxInnerCalls + 1)-th call still receives host audit denial while
  // blocking tight-loop message flooding.
  const maxInFlightToHost = Math.max(1, Number(maxInnerCalls || 1) + 1);

  function remainingTimeoutMs() {
    return Math.max(1, deadlineMs - Date.now());
  }

  function sendDoneError(error, errorName, errorCode) {
    if (finished) return;
    finished = true;
    parentPort.postMessage({
      type: "done",
      ok: false,
      error: typeof error === "string" ? error : String(error),
      errorName: typeof errorName === "string" ? errorName : "",
      errorCode: typeof errorCode === "string" ? errorCode : "",
    });
  }

  function sendDoneSuccess(payload) {
    if (finished) return;
    finished = true;
    const text = typeof payload === "string" ? payload : "null";
    const rawBytes = Buffer.byteLength(text, "utf8");
    if (rawBytes > maxRawParseBytes) {
      const safePrefixLen = Math.min(
        text.length,
        Math.max(256, maxOutputBytes * 2),
      );
      parentPort.postMessage({
        type: "done",
        ok: true,
        payload: text.slice(0, safePrefixLen),
        rawBytes,
        oversized: true,
      });
      return;
    }
    parentPort.postMessage({
      type: "done",
      ok: true,
      payload: text,
    });
  }

  function handleVmException(err) {
    let msg = "Sandbox execution failed";
    let errName = "";
    let errCode = "";
    try {
      if (err && typeof err === "object") {
        if (typeof err.name === "string") errName = err.name;
        if (typeof err.code === "string") errCode = err.code;
        if (typeof err.message === "string") msg = err.message;
        else msg = String(err);
      } else {
        msg = String(err);
      }
    } catch (_readErr) {
      msg = "Sandbox execution threw an unreadable error";
    }

    if (errCode === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      sendDoneError(
        "PTC_TIMEOUT: Batch script exceeded overall execution timeout.",
        errName,
        errCode,
      );
      return;
    }
    if (errName === "EvalError") {
      sendDoneError("PTC_ESCAPE_BLOCKED: " + msg, errName, errCode);
      return;
    }
    sendDoneError(msg, errName, errCode);
  }

  // 1. Parse-only validation as a standalone strict AsyncFunctionBody (never
  //    invoked). Rejects wrapper-breakout attempts cleanly as SyntaxError.
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    new AsyncFunction("tools", "console", '"use strict";\\n' + script + "\\n");
  } catch (err) {
    sendDoneError(
      err && typeof err.message === "string" ? err.message : String(err),
      "SyntaxError",
      "",
    );
    return;
  }

  // 2. Create isolated null-prototype VM context with zero codegen and
  //    afterEvaluate microtask isolation.
  const sandboxBase = Object.create(null);
  const context = vm.createContext(sandboxBase, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });

  // 3. Bootstrap 100% guest-realm tools, console, and outbox queue.
  const bootstrapConfigJson = JSON.stringify({
    allowedNames: allowedToolNames,
    maxConsoleLines,
    maxConsoleBytes,
    maxInFlightToHost,
    maxInnerCalls,
  });

  const bootstrapSource = \`
    (function(configJson) {
      "use strict";
      const _JSONParse = JSON.parse;
      const _JSONStringify = JSON.stringify;
      const _ObjectCreate = Object.create;
      const _ObjectDefineProperty = Object.defineProperty;
      const _ObjectDefineProperties = Object.defineProperties;
      const _ObjectFreeze = Object.freeze;
      const _ObjectHasOwn = Object.prototype.hasOwnProperty;
      const _FunctionCall = Function.prototype.call;
      const _ArrayPush = Array.prototype.push;
      const _ArraySplice = Array.prototype.splice;
      const _ArrayJoin = Array.prototype.join;
      const _Promise = Promise;
      const _PromiseResolve = Promise.resolve.bind(Promise);
      const _Error = Error;
      const _String = String;
      const _StringSlice = String.prototype.slice;

      const cfg = _JSONParse(configJson);
      const allowedNames = cfg.allowedNames;
      const maxConsoleLines = cfg.maxConsoleLines;
      const maxConsoleBytes = cfg.maxConsoleBytes;
      const maxInFlightToHost = cfg.maxInFlightToHost;
      const maxInnerCalls = cfg.maxInnerCalls;

      const outbox = [];
      const pending = _ObjectCreate(null);
      let nextCallId = 0;
      let activePending = 0;
      let consoleLineCount = 0;
      let consoleCharCount = 0;
      let consoleOverflowSent = false;

      function pushOutbox(entry) {
        _FunctionCall.call(_ArrayPush, outbox, entry);
      }

      function makeEvent(type) {
        const ev = _ObjectCreate(null);
        ev.type = type;
        return ev;
      }

      const NON_TOOL_PROPS = _ObjectCreate(null);
      NON_TOOL_PROPS.then = true;
      NON_TOOL_PROPS.toJSON = true;
      NON_TOOL_PROPS.toString = true;
      NON_TOOL_PROPS.valueOf = true;
      NON_TOOL_PROPS.constructor = true;
      NON_TOOL_PROPS.__proto__ = true;
      NON_TOOL_PROPS.prototype = true;

      function makeToolInvoker(toolName) {
        return function ptcToolInvoker(args) {
          return new _Promise(function(resolve, reject) {
            if (activePending >= maxInFlightToHost) {
              reject(new _Error(
                "PTC_MAX_INNER_CALLS_EXCEEDED: Inner tool call limit (" +
                  maxInnerCalls +
                  ') exceeded while invoking "' +
                  toolName +
                  '".'
              ));
              return;
            }
            let argsJson = "{}";
            if (args !== undefined) {
              try {
                const encoded = _JSONStringify(args);
                argsJson = encoded === undefined ? "{}" : encoded;
              } catch (err) {
                const msg = err && typeof err.message === "string"
                  ? err.message
                  : _String(err);
                reject(new _Error("Invalid tool arguments: " + msg));
                return;
              }
            }
            const id = ++nextCallId;
            const slot = _ObjectCreate(null);
            slot.resolve = resolve;
            slot.reject = reject;
            pending[id] = slot;
            activePending += 1;

            const ev = makeEvent("invoke");
            ev.id = id;
            ev.toolName = toolName;
            ev.argsJson = argsJson;
            pushOutbox(ev);
          });
        };
      }

      const toolsTarget = _ObjectCreate(null);
      for (let i = 0; i < allowedNames.length; i += 1) {
        const name = allowedNames[i];
        _ObjectDefineProperty(toolsTarget, name, {
          value: makeToolInvoker(name),
          enumerable: true,
          writable: false,
          configurable: false,
        });
      }
      _ObjectFreeze(toolsTarget);

      const tools = new Proxy(toolsTarget, {
        get(target, prop) {
          if (typeof prop !== "string") return undefined;
          if (_FunctionCall.call(_ObjectHasOwn, target, prop)) {
            return target[prop];
          }
          if (NON_TOOL_PROPS[prop]) return undefined;
          return makeToolInvoker(prop);
        },
        set() { return false; },
        deleteProperty() { return false; },
        defineProperty() { return false; },
        setPrototypeOf() { return false; },
      });

      function formatLogArg(arg) {
        if (typeof arg === "string") return arg;
        if (arg === null) return "null";
        if (arg === undefined) return "undefined";
        if (
          typeof arg === "number" ||
          typeof arg === "boolean" ||
          typeof arg === "symbol"
        ) {
          return _String(arg);
        }
        if (arg instanceof _Error) {
          return _String(arg.name) + ": " + _String(arg.message);
        }
        try {
          const json = _JSONStringify(arg);
          return json === undefined ? _String(arg) : json;
        } catch (_err) {
          return "[Unserializable]";
        }
      }

      const maxSingleLineChars = maxConsoleBytes + 1024;
      const maxTotalConsoleChars = maxConsoleBytes * 2;

      function emitConsole() {
        if (
          consoleLineCount >= maxConsoleLines ||
          consoleCharCount >= maxTotalConsoleChars
        ) {
          if (!consoleOverflowSent) {
            consoleOverflowSent = true;
            pushOutbox(makeEvent("console_truncated"));
          }
          return;
        }
        const parts = [];
        for (let i = 0; i < arguments.length; i += 1) {
          _FunctionCall.call(_ArrayPush, parts, formatLogArg(arguments[i]));
        }
        let line = _FunctionCall.call(_ArrayJoin, parts, " ");
        if (line.length > maxSingleLineChars) {
          line = _FunctionCall.call(_StringSlice, line, 0, maxSingleLineChars);
          if (!consoleOverflowSent) {
            consoleOverflowSent = true;
            pushOutbox(makeEvent("console_truncated"));
          }
        }
        consoleLineCount += 1;
        consoleCharCount += line.length;
        const ev = makeEvent("log");
        ev.line = line;
        pushOutbox(ev);
      }

      const safeConsole = _ObjectCreate(null);
      _ObjectDefineProperties(safeConsole, {
        log: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        info: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        warn: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        error: { value: emitConsole, enumerable: true, writable: false, configurable: false },
      });
      _ObjectFreeze(safeConsole);

      function resume(id, ok, payload) {
        const entry = pending[id];
        if (!entry) return;
        delete pending[id];
        if (activePending > 0) activePending -= 1;
        if (ok) {
          try {
            entry.resolve(_JSONParse(payload));
          } catch (err) {
            const msg = err && typeof err.message === "string"
              ? err.message
              : _String(err);
            entry.reject(new _Error("Invalid tool response payload: " + msg));
          }
        } else {
          entry.reject(new _Error(payload));
        }
      }

      function start(userFn) {
        _PromiseResolve()
          .then(function() {
            return _FunctionCall.call(userFn, undefined, tools, safeConsole);
          })
          .then(
            function(val) {
              try {
                const encoded = _JSONStringify(val === undefined ? null : val);
                const ev = makeEvent("done");
                ev.ok = true;
                ev.payload = encoded === undefined ? "null" : encoded;
                pushOutbox(ev);
              } catch (err) {
                const msg = err && typeof err.message === "string"
                  ? err.message
                  : _String(err);
                const ev = makeEvent("done");
                ev.ok = false;
                ev.error = "Return value is not JSON-serializable: " + msg;
                ev.errorName = "TypeError";
                ev.errorCode = "";
                pushOutbox(ev);
              }
            },
            function(err) {
              let errName = "";
              let errMsg = "";
              try {
                if (err && typeof err === "object") {
                  if (typeof err.name === "string") errName = err.name;
                  if (typeof err.message === "string") errMsg = err.message;
                  else errMsg = _String(err);
                } else {
                  errMsg = _String(err);
                }
              } catch (_e) {
                errMsg = "Sandbox error";
              }
              const ev = makeEvent("done");
              ev.ok = false;
              ev.error = errName === "EvalError"
                ? "PTC_ESCAPE_BLOCKED: " + errMsg
                : errMsg;
              ev.errorName = errName;
              ev.errorCode = "";
              pushOutbox(ev);
            }
          );
      }

      function drain() {
        const items = _FunctionCall.call(_ArraySplice, outbox, 0, outbox.length);
        if (items.length === 0) return "[]";
        let json = "[";
        for (let i = 0; i < items.length; i += 1) {
          if (i > 0) json += ",";
          json += _JSONStringify(items[i]);
        }
        json += "]";
        return json;
      }

      const g = globalThis;
      _ObjectDefineProperty(g, "tools", {
        value: tools,
        enumerable: true,
        writable: false,
        configurable: false,
      });
      _ObjectDefineProperty(g, "console", {
        value: safeConsole,
        enumerable: true,
        writable: false,
        configurable: false,
      });
      const sealedUndefined = [
        "eval",
        "Function",
        "WebAssembly",
        "global",
        "process",
        "require",
        "Buffer",
        "fs",
        "net",
        "fetch",
        "module",
        "exports",
        "globalThis",
      ];
      for (let i = 0; i < sealedUndefined.length; i += 1) {
        try {
          _ObjectDefineProperty(g, sealedUndefined[i], {
            value: undefined,
            enumerable: false,
            writable: false,
            configurable: false,
          });
        } catch (_err) {
          // Ignore non-configurable builtins if any.
        }
      }

      const handles = _ObjectCreate(null);
      handles.start = start;
      handles.resume = resume;
      handles.drain = drain;
      return handles;
    })
  \`;

  let bootHandles;
  try {
    const bootFactory = vm.runInContext(bootstrapSource, context, {
      timeout: remainingTimeoutMs(),
      filename: "ptc-bootstrap.vm.js",
    });
    bootHandles = bootFactory(bootstrapConfigJson);
  } catch (err) {
    handleVmException(err);
    return;
  }

  // 4. Compile validated async script inside locked-down VM via vm.compileFunction.
  let userFn;
  try {
    userFn = vm.compileFunction(
      'return (async function __ptc_user__(tools, console) {\\n"use strict";\\n' +
        script +
        "\\n})(tools, console);",
      ["tools", "console"],
      {
        parsingContext: context,
        filename: "ptc-batch-script.vm.js",
      },
    );
  } catch (err) {
    handleVmException(err);
    return;
  }

  function flushOutbox() {
    if (finished) return;
    const raw = bootHandles.drain();
    if (typeof raw !== "string" || raw === "[]") return;
    let events;
    try {
      events = JSON.parse(raw);
    } catch (err) {
      sendDoneError(
        "PTC sandbox outbox decode failed: " +
          (err && typeof err.message === "string" ? err.message : String(err)),
        "Error",
        "",
      );
      return;
    }
    if (!Array.isArray(events)) return;
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev || typeof ev !== "object") continue;
      if (ev.type === "log" && typeof ev.line === "string") {
        parentPort.postMessage({ type: "log", line: ev.line });
      } else if (ev.type === "console_truncated") {
        parentPort.postMessage({ type: "console_truncated" });
      } else if (
        ev.type === "invoke" &&
        typeof ev.id === "number" &&
        typeof ev.toolName === "string" &&
        typeof ev.argsJson === "string"
      ) {
        if (inFlightToHost >= maxInFlightToHost) {
          continue;
        }
        inFlightToHost += 1;
        parentPort.postMessage({
          type: "invoke",
          id: ev.id,
          toolName: ev.toolName,
          argsJson: ev.argsJson,
        });
      } else if (ev.type === "done") {
        if (ev.ok === true) {
          sendDoneSuccess(ev.payload);
        } else {
          sendDoneError(
            ev.error || "Script failed",
            ev.errorName,
            ev.errorCode,
          );
        }
        return;
      }
    }
  }

  function runMicrotaskCheckpoint() {
    if (finished) return;
    if (Date.now() >= deadlineMs) {
      sendDoneError(
        "PTC_TIMEOUT: Batch script exceeded overall execution timeout.",
        "Error",
        "ERR_SCRIPT_EXECUTION_TIMEOUT",
      );
      return;
    }
    try {
      vm.runInContext("1", context, {
        timeout: remainingTimeoutMs(),
        filename: "ptc-checkpoint.vm.js",
      });
    } catch (err) {
      try {
        flushOutbox();
      } catch (_flushErr) {
        // Ignore secondary flush errors after VM abort.
      }
      handleVmException(err);
      return;
    }
    flushOutbox();
  }

  parentPort.on("message", (msg) => {
    if (finished || !msg || typeof msg !== "object") return;
    if (msg.type === "tool_result" && typeof msg.id === "number") {
      if (inFlightToHost > 0) inFlightToHost -= 1;
      try {
        bootHandles.resume(
          msg.id,
          Boolean(msg.ok),
          typeof msg.payload === "string" ? msg.payload : "",
        );
      } catch (err) {
        handleVmException(err);
        return;
      }
      runMicrotaskCheckpoint();
    }
  });

  try {
    bootHandles.start(userFn);
  } catch (err) {
    handleVmException(err);
    return;
  }
  runMicrotaskCheckpoint();
})();
`;
