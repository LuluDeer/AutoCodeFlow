/**
 * S5 终端面板文案（zh/en 成对，缺键回退键名）。
 *
 * 用 resolveRendererLocale 跟随全局 locale（与 texts.ts / texts-session.ts 同口径），
 * selftest 可通过注入 i18n 模块切换 locale，两侧都验。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export type TerminalTextKey = keyof typeof ZH;

export interface TerminalTexts {
  (key: TerminalTextKey, ...args: (string | number | boolean)[]): string;
}

const ZH = {
  'terminal.title': '终端',
  'terminal.cwd': '目录',
  'terminal.pid': '进程',
  'terminal.pid.unknown': '未启动',
  'terminal.ctrlc': '中断 (Ctrl+C)',
  'terminal.clear': '清屏',
  'terminal.close': '关闭终端',
  'terminal.tabs': '终端标签',
  'terminal.tab.label': (index) => `终端 ${index}`,
  'terminal.tab.new': '新建终端标签',
  'terminal.tab.close': '关闭终端标签',
  'terminal.tab.limit': '最多 4 个终端标签',
  'terminal.placeholder': '输入命令，Enter 发送',
  'terminal.bridge.missing': '需新版客户端：当前桌面端不支持可输入终端，请升级后重试。',
  'terminal.bridge.failed': '终端启动失败',
  'terminal.session.started': (sessionId) => `终端已就绪（${sessionId}）`,
  'terminal.lines': (count) => `${count} 行`,
  'terminal.lineNumbers': '显示行号',
  'terminal.retry': '重试',
  'terminal.noOutput': '暂无输出',
  'terminal.command.failed': '命令发送失败',
} satisfies Record<string, TextEntry>;

const EN: Record<string, TextEntry> = {
  'terminal.title': 'Terminal',
  'terminal.cwd': 'Directory',
  'terminal.pid': 'PID',
  'terminal.pid.unknown': 'Not started',
  'terminal.ctrlc': 'Interrupt (Ctrl+C)',
  'terminal.clear': 'Clear',
  'terminal.close': 'Close terminal',
  'terminal.tabs': 'Terminal tabs',
  'terminal.tab.label': (index) => `Terminal ${index}`,
  'terminal.tab.new': 'New terminal tab',
  'terminal.tab.close': 'Close terminal tab',
  'terminal.tab.limit': 'At most 4 terminal tabs',
  'terminal.placeholder': 'Type a command and press Enter',
  'terminal.bridge.missing': 'Requires a newer client: this desktop build has no interactive terminal support.',
  'terminal.bridge.failed': 'Failed to start terminal',
  'terminal.session.started': (sessionId) => `Terminal ready (${sessionId})`,
  'terminal.lines': (count) => `${count} lines`,
  'terminal.lineNumbers': 'Show line numbers',
  'terminal.retry': 'Retry',
  'terminal.noOutput': 'No output yet',
  'terminal.command.failed': 'Failed to send command',
};

export const TERMINAL_TEXTS_ZH = ZH;
export const TERMINAL_TEXTS_EN = EN;

/** 与 texts.ts 同口径：缺键回退键名。 */
export function terminalT(key: string, ...args: (string | number | boolean)[]): string {
  const locale = getRendererLocale();
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}

export function createTerminalTexts(locale: 'zh' | 'en'): TerminalTexts {
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  return (key, ...args) => {
    const entry = table[key] ?? key;
    return typeof entry === 'function' ? String(entry(...args)) : String(entry);
  };
}
