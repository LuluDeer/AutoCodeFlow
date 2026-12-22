import { Writable } from 'node:stream';
import {
  createExecutorLogger,
  resolveLogFormat,
  resolveLogLevel,
  runWithTrace,
} from './logger';

/**
 * 捕获型 logger：通过 options.stream 注入内存 Writable，不写真实 stdout、
 * 不依赖 console 是否被 jest 拦截（全量套件跑时 jest 会代理 console）。
 */
function capturingLogger(env: NodeJS.ProcessEnv) {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  const log = createExecutorLogger(env, { stream });
  return { log, read: () => chunks.join('') };
}

function outputLines(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

describe('logger env parsing', () => {
  it('resolveLogLevel accepts whitelisted levels, case/whitespace tolerant', () => {
    expect(resolveLogLevel('error')).toBe('error');
    expect(resolveLogLevel('warn')).toBe('warn');
    expect(resolveLogLevel(' INFO ')).toBe('info');
    expect(resolveLogLevel('http')).toBe('http');
    expect(resolveLogLevel('verbose')).toBe('verbose');
    expect(resolveLogLevel('DEBUG')).toBe('debug');
    expect(resolveLogLevel('silly')).toBe('silly');
  });

  it('resolveLogLevel falls back to info for missing/invalid values', () => {
    expect(resolveLogLevel(undefined)).toBe('info');
    expect(resolveLogLevel('')).toBe('info');
    expect(resolveLogLevel('trace')).toBe('info');
    expect(resolveLogLevel('warning')).toBe('info');
  });

  it('resolveLogFormat only enables json when explicitly requested', () => {
    expect(resolveLogFormat('json')).toBe('json');
    expect(resolveLogFormat(' JSON ')).toBe('json');
    expect(resolveLogFormat('text')).toBe('text');
    expect(resolveLogFormat('yaml')).toBe('text');
    expect(resolveLogFormat(undefined)).toBe('text');
  });
});

describe('logger output formats', () => {
  it('LOG_FORMAT=json emits one parseable line with timestamp/level/message', () => {
    const { log, read } = capturingLogger({ LOG_LEVEL: 'debug', LOG_FORMAT: 'json' });
    log.info('structured hello');

    const lines = outputLines(read());
    expect(lines).toHaveLength(1);

    const parsed = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(parsed.level).toBe('info');
    expect(parsed.message).toBe('structured hello');
    expect(typeof parsed.timestamp).toBe('string');
    expect(parsed.traceId).toBeUndefined();
  });

  it('JSON format adds traceId from AsyncLocalStorage when present', () => {
    const traceId = 'a'.repeat(32);
    const { log, read } = capturingLogger({ LOG_LEVEL: 'info', LOG_FORMAT: 'json' });
    runWithTrace({ traceId }, () => log.info('traced json'));

    const parsed = JSON.parse(outputLines(read())[0]) as Record<string, unknown>;
    expect(parsed.message).toBe('traced json');
    expect(parsed.traceId).toBe(traceId);
  });

  it('JSON format keeps error stack (format.errors)', () => {
    const { log, read } = capturingLogger({ LOG_LEVEL: 'error', LOG_FORMAT: 'json' });
    log.error(new Error('boom'));

    const parsed = JSON.parse(outputLines(read())[0]) as Record<string, unknown>;
    expect(parsed.level).toBe('error');
    expect(parsed.message).toBe('boom');
    expect(String(parsed.stack)).toContain('Error: boom');
  });

  it('default (LOG_FORMAT unset) and explicit text keep the existing text format', () => {
    const defaultLogger = capturingLogger({ LOG_LEVEL: 'info' });
    defaultLogger.log.info('plain hello');
    const optedOut = capturingLogger({ LOG_LEVEL: 'info', LOG_FORMAT: 'text' });
    optedOut.log.info('opt out');

    const lines = [...outputLines(defaultLogger.read()), ...outputLines(optedOut.read())];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\S+ \[INFO\] plain hello$/);
    expect(lines[1]).toMatch(/^\S+ \[INFO\] opt out$/);
    expect(() => JSON.parse(lines[0])).toThrow();
  });

  it('text format keeps the [trace=...] segment', () => {
    const traceId = 'b'.repeat(32);
    const { log, read } = capturingLogger({ LOG_LEVEL: 'info', LOG_FORMAT: 'text' });
    runWithTrace({ traceId }, () => log.warn('traced text'));

    expect(outputLines(read())[0]).toMatch(
      new RegExp(`^\\S+ \\[WARN\\] \\[trace=${traceId}\\] traced text$`),
    );
  });

  it('LOG_LEVEL drives the logger level and invalid values fall back to info', () => {
    expect(capturingLogger({ LOG_LEVEL: 'debug' }).log.level).toBe('debug');
    expect(capturingLogger({ LOG_LEVEL: 'not-a-level' }).log.level).toBe('info');
    expect(capturingLogger({}).log.level).toBe('info');
  });

  it('messages below the configured level are not emitted', () => {
    const { log, read } = capturingLogger({ LOG_LEVEL: 'warn', LOG_FORMAT: 'json' });
    log.info('should not appear');
    log.warn('should appear');

    const lines = outputLines(read());
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0]) as Record<string, unknown>).level).toBe('warn');
  });
});
