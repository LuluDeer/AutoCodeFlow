/**
 * P1 shutdown re-entrancy & outer hard-exit watchdog regression suite.
 *
 * NOTE (check:executor-node-env-hermetic): executor-node specs must NEVER
 * import/require `src/main.ts` directly (because `main.ts` calls `dotenv.config`
 * and starts Express at module top-level). Instead, we transpile and evaluate
 * ONLY the `createShutdownCoordinator` implementation extracted directly from
 * `src/main.ts` in an isolated VM context (zero `.env` loading, zero server
 * bind) and assert `main.ts` wires every shutdown trigger through it.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import * as ts from 'typescript';

interface ShutdownCoordinatorDeps {
  graceMs?: number;
  hardExitSlackMs?: number;
  isShuttingDown: () => boolean;
  setShuttingDown: (shuttingDown: boolean) => void;
  runDrain: (signal: string, graceMs: number) => Promise<void>;
  exit: (code: number) => void;
  onLogError?: (message: string) => void;
}

interface ShutdownCoordinator {
  gracefulShutdown(signal: string, exitCode?: number): Promise<void>;
  fatalShutdown(reason: string): Promise<void>;
  getPendingExitCode(): number;
}

type CreateShutdownCoordinatorFn = (deps: ShutdownCoordinatorDeps) => ShutdownCoordinator;

const MAIN_TS_PATH = path.resolve(__dirname, 'main.ts');
const mainSource = fs.readFileSync(MAIN_TS_PATH, 'utf8');

function loadRealShutdownCoordinatorFromMainSource(): {
  SHUTDOWN_GRACE_MS: number;
  SHUTDOWN_HARD_EXIT_SLACK_MS: number;
  createShutdownCoordinator: CreateShutdownCoordinatorFn;
} {
  const startMarker = 'export const SHUTDOWN_GRACE_MS';
  const endMarker = 'async function performGracefulDrain';
  const startIdx = mainSource.indexOf(startMarker);
  const endIdx = mainSource.indexOf(endMarker);
  if (startIdx < 0 || endIdx <= startIdx) {
    throw new Error('Failed to locate createShutdownCoordinator section in main.ts');
  }
  const snippet = mainSource.slice(startIdx, endIdx);
  const transpiled = ts.transpileModule(snippet, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exportsObj: Record<string, unknown> = {};
  const sandbox = {
    exports: exportsObj,
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
  };
  vm.runInNewContext(transpiled.outputText, sandbox, { filename: 'main-shutdown-snippet.js' });
  return exportsObj as unknown as {
    SHUTDOWN_GRACE_MS: number;
    SHUTDOWN_HARD_EXIT_SLACK_MS: number;
    createShutdownCoordinator: CreateShutdownCoordinatorFn;
  };
}

describe('P1: main.ts shutdown coordinator re-entrancy & hard-exit watchdog', () => {
  const {
    SHUTDOWN_GRACE_MS,
    SHUTDOWN_HARD_EXIT_SLACK_MS,
    createShutdownCoordinator,
  } = loadRealShutdownCoordinatorFromMainSource();

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('fatalShutdown arriving mid-SIGTERM drain awaits the shared shutdownPromise and escalates exitCode 0 -> 1 without premature hard-kill', async () => {
    let shuttingDown = false;
    let releaseDrain!: () => void;
    const runDrain = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseDrain = resolve;
        }),
    );
    const exit = jest.fn();
    const onLogError = jest.fn();

    const coordinator = createShutdownCoordinator({
      graceMs: 30_000,
      hardExitSlackMs: 15_000,
      isShuttingDown: () => shuttingDown,
      setShuttingDown: (v) => {
        shuttingDown = v;
      },
      runDrain,
      exit,
      onLogError,
    });

    // 1. SIGTERM initiates graceful drain (exitCode=0).
    const sigtermPromise = coordinator.gracefulShutdown('SIGTERM', 0);
    expect(shuttingDown).toBe(true);
    expect(runDrain).toHaveBeenCalledTimes(1);
    expect(coordinator.getPendingExitCode()).toBe(0);

    // 2. Mid-drain, an unhandledRejection triggers fatalShutdown.
    let fatalResolved = false;
    const fatalPromise = coordinator.fatalShutdown('unhandledRejection: boom').then(() => {
      fatalResolved = true;
    });
    await Promise.resolve();

    // Critical P1 assertions:
    //  - Drain runs ONCE (no re-entrant drain).
    //  - fatalShutdown does NOT resolve early and does NOT call process.exit(1) mid-drain.
    //  - pendingExitCode escalates monotonically from 0 to 1.
    expect(runDrain).toHaveBeenCalledTimes(1);
    expect(fatalResolved).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    expect(coordinator.getPendingExitCode()).toBe(1);

    // 3. Drain completes -> exits ONCE with escalated code 1, both callers resolve.
    releaseDrain();
    await Promise.all([sigtermPromise, fatalPromise]);
    expect(fatalResolved).toBe(true);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('SIGTERM arriving during fatalShutdown preserves exitCode=1 (never downgrades to 0)', async () => {
    let shuttingDown = false;
    let releaseDrain!: () => void;
    const exit = jest.fn();

    const coordinator = createShutdownCoordinator({
      graceMs: 30_000,
      hardExitSlackMs: 15_000,
      isShuttingDown: () => shuttingDown,
      setShuttingDown: (v) => {
        shuttingDown = v;
      },
      runDrain: () =>
        new Promise<void>((resolve) => {
          releaseDrain = resolve;
        }),
      exit,
    });

    const fatalPromise = coordinator.fatalShutdown('uncaughtException: crash');
    const sigtermPromise = coordinator.gracefulShutdown('SIGTERM', 0);
    expect(coordinator.getPendingExitCode()).toBe(1);
    expect(exit).not.toHaveBeenCalled();

    releaseDrain();
    await Promise.all([fatalPromise, sigtermPromise]);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('attaches the outer hard-exit watchdog (graceMs + 15_000) to normal SIGTERM shutdown as well as fatalShutdown', async () => {
    expect(SHUTDOWN_GRACE_MS).toBe(30_000);
    expect(SHUTDOWN_HARD_EXIT_SLACK_MS).toBe(15_000);

    let shuttingDown = false;
    const exit = jest.fn();
    const onLogError = jest.fn();

    const coordinator = createShutdownCoordinator({
      graceMs: SHUTDOWN_GRACE_MS,
      hardExitSlackMs: SHUTDOWN_HARD_EXIT_SLACK_MS,
      isShuttingDown: () => shuttingDown,
      setShuttingDown: (v) => {
        shuttingDown = v;
      },
      // Simulate a stalled drain (e.g. hung callback thread or network flush).
      runDrain: () => new Promise<void>(() => undefined),
      exit,
      onLogError,
    });

    void coordinator.gracefulShutdown('SIGTERM', 0);
    jest.advanceTimersByTime(44_999);
    expect(exit).not.toHaveBeenCalled();

    // Escalate via fatalShutdown right before watchdog expiry -> watchdog uses code 1.
    void coordinator.fatalShutdown('unhandledRejection: stall');
    jest.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(onLogError).toHaveBeenCalledWith(expect.stringContaining('45000ms'));
  });

  it('clears the outer watchdog when drain finishes cleanly so exit is called only once', async () => {
    let shuttingDown = false;
    const exit = jest.fn();

    const coordinator = createShutdownCoordinator({
      graceMs: 30_000,
      hardExitSlackMs: 15_000,
      isShuttingDown: () => shuttingDown,
      setShuttingDown: (v) => {
        shuttingDown = v;
      },
      runDrain: async () => undefined,
      exit,
    });

    await coordinator.gracefulShutdown('SIGTERM', 0);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);

    jest.advanceTimersByTime(60_000);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('main.ts routes all shutdown paths through shutdownCoordinator with no premature process.exit in fatalShutdown', () => {
    expect(mainSource).toContain('const shutdownCoordinator = createShutdownCoordinator(');
    expect(mainSource).toContain('return shutdownCoordinator.gracefulShutdown(signal, exitCode);');
    expect(mainSource).toContain('void shutdownCoordinator.fatalShutdown(reason);');
    // Ensure old premature hard-kill pattern inside fatalShutdown is gone.
    const fatalFnMatch = mainSource.match(/function fatalShutdown[\s\S]*?\n\}/);
    expect(fatalFnMatch).not.toBeNull();
    expect(fatalFnMatch![0]).not.toContain('process.exit(');
  });
});
