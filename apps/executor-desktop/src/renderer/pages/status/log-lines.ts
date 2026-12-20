/** 状态页运行日志行：规范化、合并、心跳过滤等纯函数与共享类型。 */

export type LogLevel = 'error' | 'warn' | '';
export interface LogLine { id: number; level: LogLevel; text: string; }
export type LogLevelFilter = 'all' | 'warn' | 'error';

export const MAX_LOG_LINES = 2000;
export const PREVIEW_LOG_LINES = 120;

let nextLogLineId = 0;

export function makeLogLine(level: LogLevel, text: string): LogLine {
  return { id: ++nextLogLineId, level, text };
}

export function retainRecentLogs(lines: LogLine[]): LogLine[] {
  return lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : lines;
}

export function mergeHistoryWithLive(history: LogLine[], live: LogLine[]): LogLine[] {
  const maxOverlap = Math.min(history.length, live.length);
  let overlap = 0;
  for (let count = maxOverlap; count > 0; count--) {
    let same = true;
    for (let i = 0; i < count; i++) {
      const a = history[history.length - count + i];
      const b = live[i];
      if (a.level !== b.level || a.text !== b.text) { same = false; break; }
    }
    if (same) { overlap = count; break; }
  }
  return retainRecentLogs([...history, ...live.slice(overlap)]);
}

const OUTER_LOG_RE =
  /^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}\.\d{3})\] \[(info|warn|error|debug)\] (?:\[(executor(?::err)?)\] )?(.*)$/;
const INNER_LOG_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}\.\d{3})Z \[(INFO|WARN|ERROR|DEBUG)\] (.*)$/;
const TRACE_ID_RE = /^\[([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\] (.*)$/i;
const ROUTINE_HEARTBEAT_RE = / (Sending heartbeat|Heartbeat succeeded)$/;

export function isRoutineHeartbeatLine(text: string): boolean {
  return ROUTINE_HEARTBEAT_RE.test(text);
}

function utcToLocalClock(datePart: string, timePart: string): string {
  const d = new Date(`${datePart}T${timePart}Z`);
  if (Number.isNaN(d.getTime())) return timePart;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function normalizeLogLine(raw: string): LogLine {
  let clock = '';
  let level = '';
  let rest = raw;
  let childErr = false;

  const outer = OUTER_LOG_RE.exec(raw);
  if (outer) {
    clock = outer[2];
    level = outer[3].toUpperCase();
    childErr = outer[4] === 'executor:err';
    rest = outer[5].replace(/^\s+/, '');
    const tag = /^\[(executor(?::err)?)\]\s+(.*)$/.exec(rest);
    if (tag) {
      if (!childErr) childErr = tag[1] === 'executor:err';
      rest = tag[2];
    }
  }

  const inner = INNER_LOG_RE.exec(rest);
  if (inner) {
    if (!clock) clock = utcToLocalClock(inner[1], inner[2]);
    level = inner[3];
    rest = inner[4];
  }

  const trace = TRACE_ID_RE.exec(rest);
  if (trace) rest = `[${trace[1]}] ${trace[2]}`;

  let lvl: LogLevel = '';
  if (childErr || level === 'ERROR') lvl = 'error';
  else if (level === 'WARN') lvl = 'warn';
  else {
    const l = rest.toLowerCase();
    if (l.includes('error') || l.includes('failed') || l.includes('err ')) lvl = 'error';
    else if (l.includes('warn')) lvl = 'warn';
  }

  if (!clock && !level) return makeLogLine(lvl, raw);
  return makeLogLine(lvl, `[${clock}]${level ? ` [${level}]` : ''} ${rest}`);
}
