/**
 * R30 命令中心异步检索场景：防抖 / 过期丢弃 / 失败不缓存 + 重试 / 加载态 / 工作区文件旧列表。
 * 从 command-center.selftest.mjs 拆出，守住单文件非注释行 ≤900 的体量闸。
 */
export async function runCommandCenterR30Cases({ loadTs, ccDeps, data, eq, ok }) {
  // 真 hook：防抖 / 过期丢弃 / 失败不缓存 + 重试真的重发 / 成功缓存 / 加载态。
  {
    const flushMicrotasks = async () => {
      for (let i = 0; i < 16; i += 1) await Promise.resolve();
    };
    function makeHookHarness() {
      const slots = [];
      let index = 0;
      let effects = [];
      const ReactStub = {
        createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
        useState(initial) {
          const at = index++;
          if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial };
          return [slots[at].value, (next) => {
            slots[at].value = typeof next === 'function' ? next(slots[at].value) : next;
          }];
        },
        useRef(initial) {
          const at = index++;
          if (!(at in slots)) slots[at] = { current: initial };
          return slots[at];
        },
        useEffect(fn, deps) {
          const at = index++;
          const prev = slots[at];
          const same = Boolean(prev) && Array.isArray(prev.deps) && Array.isArray(deps)
            && prev.deps.length === deps.length && deps.every((value, i) => Object.is(value, prev.deps[i]));
          if (!same) effects.push({ at, fn, deps });
        },
        useMemo(fn) { index += 1; return fn(); },
      };
      ReactStub.default = ReactStub;
      return {
        React: ReactStub,
        render(fn) { index = 0; effects = []; return fn(); },
        flush() {
          const pending = effects;
          effects = [];
          for (const { at, fn, deps } of pending) {
            if (slots[at]?.cleanup) slots[at].cleanup();
            const cleanup = fn();
            slots[at] = { ...(slots[at] ?? {}), deps, cleanup };
          }
        },
      };
    }
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let timers = [];
    globalThis.setTimeout = (fn, ms) => {
      const timer = { fn, ms, canceled: false, fired: false };
      timers.push(timer);
      return timer;
    };
    globalThis.clearTimeout = (timer) => { if (timer) timer.canceled = true; };
    const activeTimers = () => timers.filter((timer) => !timer.canceled && !timer.fired);
    const fireTimers = async () => {
      for (const timer of activeTimers()) {
        timer.fired = true;
        timer.fn();
      }
      await flushMicrotasks();
    };
    try {
      // 防抖：快速换 query 只发最后一次；200ms 窗口内零请求。
      {
        timers = [];
        const harness = makeHookHarness();
        const hook = loadTs('CommandCenter.tsx', { ...ccDeps, react: harness.React }).useSessionSearch;
        const calls = [];
        globalThis.window.electronAPI = {
          searchSessions: async (query) => {
            calls.push(query);
            return { ok: true, data: [{ sessionId: 'hit-1', title: '远端', snippet: `snippet ${query}` }] };
          },
        };
        const render = (open, query) => harness.render(() => hook(open, query));
        let state = render(true, 'n');
        eq(state.status, 'loading', '查询首帧即 loading');
        harness.flush();
        eq(calls, [], '防抖等待期间不发请求');
        eq(activeTimers().length, 1, '只排一个防抖定时器');
        ok(activeTimers()[0].ms >= 150 && activeTimers()[0].ms <= 250, '防抖窗口 150–250ms');
        state = render(true, 'needle');
        harness.flush();
        eq(activeTimers().length, 1, '换 query 取消旧定时器');
        eq(timers.filter((timer) => !timer.fired).length, 2, '新 query 重新排定时器');
        eq(calls, [], '防抖窗口内仍不发请求');
        await fireTimers();
        eq(calls, ['needle'], '防抖后只发最后一次 query');
        state = render(true, 'needle');
        eq(state.status, 'success', '成功后恢复结果');
        eq(state.hits.map((hit) => hit.sessionId), ['hit-1'], '成功结果入状态');
        harness.flush();
        await flushMicrotasks();
        state = render(true, 'needle');
        eq(calls, ['needle'], '成功结果按 query 缓存');
        eq(state.status, 'success', '缓存命中仍为成功态');
        state = render(false, 'needle');
        harness.flush();
        eq(state.status, 'idle', '关闭时回到 idle');
        eq(state.hits, [], '关闭时清空命中');
      }

      // 过期丢弃：先发 old、再发 new，new 先回、old 后回不得覆盖。
      {
        timers = [];
        const harness = makeHookHarness();
        const hook = loadTs('CommandCenter.tsx', { ...ccDeps, react: harness.React }).useSessionSearch;
        const calls = [];
        let resolveOld;
        let resolveNew;
        const oldGate = new Promise((resolveGate) => { resolveOld = resolveGate; });
        const newGate = new Promise((resolveGate) => { resolveNew = resolveGate; });
        globalThis.window.electronAPI = {
          searchSessions: (query) => {
            calls.push(query);
            return query === 'old' ? oldGate : newGate;
          },
        };
        const render = (open, query) => harness.render(() => hook(open, query));
        let state = render(true, 'old');
        harness.flush();
        await fireTimers();
        eq(calls, ['old'], '旧 query 请求已发出');
        state = render(true, 'new');
        harness.flush();
        eq(state.status, 'loading', '换 query 立即 loading');
        await fireTimers();
        eq(calls, ['old', 'new'], '新 query 请求已发出');
        resolveNew({ ok: true, data: [{ sessionId: 'new-hit', title: 'New', snippet: 'new' }] });
        await flushMicrotasks();
        state = render(true, 'new');
        eq(state.status, 'success', '新 query 成功');
        eq(state.hits.map((hit) => hit.sessionId), ['new-hit'], '新 query 结果入状态');
        resolveOld({ ok: true, data: [{ sessionId: 'old-hit', title: 'Old', snippet: 'old' }] });
        await flushMicrotasks();
        state = render(true, 'new');
        eq(state.hits.map((hit) => hit.sessionId), ['new-hit'], '过期响应被 seq 丢弃');
        eq(state.status, 'success', '过期响应不改状态');
      }

      // 失败不缓存、重试真的重发同一 query，成功后恢复。
      {
        timers = [];
        const harness = makeHookHarness();
        const hook = loadTs('CommandCenter.tsx', { ...ccDeps, react: harness.React }).useSessionSearch;
        const calls = [];
        let attempt = 0;
        globalThis.window.electronAPI = {
          searchSessions: async (query) => {
            calls.push(query);
            attempt += 1;
            if (attempt === 1) return { ok: false, error: 'ipc down' };
            return { ok: true, data: [{ sessionId: 'ok-1', title: 'OK', snippet: 'ok' }] };
          },
        };
        const render = (open, query) => harness.render(() => hook(open, query));
        let state = render(true, 'needle');
        harness.flush();
        await fireTimers();
        state = render(true, 'needle');
        eq(state.status, 'error', 'ok:false 进入失败态');
        eq(state.hits, [], '失败态无远端命中');
        eq(calls, ['needle'], '失败只请求一次');
        state = render(true, 'needle');
        harness.flush();
        await flushMicrotasks();
        eq(calls, ['needle'], '失败后重复渲染不自激重发');
        state.retry();
        state = render(true, 'needle');
        harness.flush();
        eq(activeTimers().length, 1, '重试重新进入防抖');
        await fireTimers();
        eq(calls, ['needle', 'needle'], '重试真的重发同一 query（失败未缓存）');
        state = render(true, 'needle');
        eq(state.status, 'success', '重试成功后恢复结果');
        eq(state.hits.map((hit) => hit.sessionId), ['ok-1'], '重试结果入状态');
      }

      // 工作区文件：换 root 先清空；ok:false / reject 不残留旧列表并报告错误。
      {
        const harness = makeHookHarness();
        const wf = loadTs('useWorkspaceFiles.ts', { react: harness.React, './data': data });
        const calls = [];
        let result = () => ({ ok: true, data: ['src/a.ts'] });
        globalThis.window.electronAPI = {
          listWorkspaceFiles: async (input) => {
            calls.push(input.sessionId);
            return result(input);
          },
        };
        const render = (sessions, enabled) => harness.render(() => wf.useWorkspaceFiles(sessions, enabled));
        const ws = (root) => [{ id: `s-${root}`, title: root, workspaceRoot: root }];
        let state = render(ws('/w-a'), true);
        harness.flush();
        await flushMicrotasks();
        state = render(ws('/w-a'), true);
        eq(state.files.map((file) => file.path), ['src/a.ts'], '工作区文件成功加载');
        eq(state.error, false, '成功无错误态');
        result = () => ({ ok: false, error: 'denied' });
        state = render(ws('/w-b'), true);
        harness.flush();
        state = render(ws('/w-b'), true);
        eq(state.files, [], '换工作区先清空旧列表');
        await flushMicrotasks();
        state = render(ws('/w-b'), true);
        eq(state.files, [], 'ok:false 后列表为空');
        eq(state.error, true, 'ok:false 报告错误态');
        result = () => ({ ok: true, data: ['lib/b.ts'] });
        state = render(ws('/w-c'), true);
        harness.flush();
        await flushMicrotasks();
        state = render(ws('/w-c'), true);
        eq(state.files.map((file) => file.path), ['lib/b.ts'], '成功后恢复列表');
        eq(state.error, false, '成功后清除错误态');
        result = () => { throw new Error('ipc down'); };
        state = render(ws('/w-d'), true);
        harness.flush();
        await flushMicrotasks();
        state = render(ws('/w-d'), true);
        eq(state.files, [], 'reject 时清空上个工作区旧列表');
        eq(state.error, true, 'reject 报告错误态');
        result = () => ({ ok: true, data: ['src/e.ts'] });
        state = render(ws('/w-e'), true);
        harness.flush();
        await flushMicrotasks();
        state = render(ws('/w-e'), true);
        eq(state.files.map((file) => file.path), ['src/e.ts'], '失败后再次成功恢复列表');
        eq(state.error, false, '再次成功清除错误态');
        state = render(ws('/w-e'), false);
        harness.flush();
        state = render(ws('/w-e'), false);
        eq(state.files, [], '关闭时清空列表');
        eq(state.error, false, '关闭时清除错误态');
        eq(calls, ['s-/w-a', 's-/w-b', 's-/w-c', 's-/w-d', 's-/w-e'], '每个工作区只请求一次');
      }
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      globalThis.window.electronAPI = {};
    }
  }
}
