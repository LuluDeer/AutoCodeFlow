/**
 * 兼容层：旧调用方仍从本模块拿默认导出与 props 类型；
 * S7 范围化命令中心的实现拆到 ./command-center，保持单文件 <300 行。
 */
export type { CommandPaletteProps, PaletteTab } from './command-center/types';
export { searchTranscript } from './command-center/data';
export { default } from './command-center/CommandCenter';
