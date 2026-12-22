/**
 * R25 助手消息「赞/踩」：本机标注（纯函数 + localStorage）。
 *
 * 契约：只在本机按 `sessionId::stepId` 记录 'up' | 'down'；同档再点取消、
 * 异档切换。不接 IPC、不写主进程、不宣称上报。所有坏值安全回落为空表。
 */
export const MESSAGE_FEEDBACK_STORAGE_KEY = 'acf.localAgent.messageFeedback.v1';
export const MESSAGE_FEEDBACK_MAX_RECORDS = 200;
export const MESSAGE_FEEDBACK_SEPARATOR = '::';

export type MessageFeedback = 'up' | 'down';
export type MessageFeedbackMap = Record<string, MessageFeedback>;

const ID_MAX = 128;
const KEY_MAX = ID_MAX * 2 + MESSAGE_FEEDBACK_SEPARATOR.length;

/** id 白名单：非空、限长、无分隔符、无控制字符/行分隔符。坏值一律回落空串。 */
function usableId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const id = value.trim();
  if (!id || id.length > ID_MAX) return '';
  if (id.includes(MESSAGE_FEEDBACK_SEPARATOR)) return '';
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(id)) return '';
  return id;
}

/** 合法的存储键必须恰好两段，且两段各自都是归一化后的 id（防止键注入/歧义）。 */
function usableKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length > KEY_MAX) return false;
  const parts = key.split(MESSAGE_FEEDBACK_SEPARATOR);
  if (parts.length !== 2) return false;
  return usableId(parts[0]) === parts[0] && usableId(parts[1]) === parts[1];
}

/** 拼 `sessionId::stepId`；任一 id 非法返回空串，调用方据此不渲染/不写入。 */
export function messageFeedbackKey(sessionId: unknown, stepId: unknown): string {
  const sid = usableId(sessionId);
  const id = usableId(stepId);
  if (!sid || !id) return '';
  const key = `${sid}${MESSAGE_FEEDBACK_SEPARATOR}${id}`;
  return key.length <= KEY_MAX ? key : '';
}

/** 解析存储内容：非对象/数组/坏值/坏键/超量一律安全回落，最多保留 200 条。 */
export function parseMessageFeedback(raw: unknown): MessageFeedbackMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: MessageFeedbackMap = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MESSAGE_FEEDBACK_MAX_RECORDS) break;
    if (!usableKey(key)) continue;
    if (value !== 'up' && value !== 'down') continue;
    out[key] = value;
    count += 1;
  }
  return out;
}

/** 读 localStorage；JSON 坏值/异常/无 storage 均回落空表，不抛。 */
export function readMessageFeedback(storage: Storage | null | undefined): MessageFeedbackMap {
  if (!storage || typeof storage.getItem !== 'function') return {};
  try {
    const raw = storage.getItem(MESSAGE_FEEDBACK_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.trim() === '') return {};
    return parseMessageFeedback(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** 写 localStorage；异常返回 false，调用方不得据此宣称已记录。 */
export function writeMessageFeedback(
  storage: Storage | null | undefined,
  records: MessageFeedbackMap,
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(MESSAGE_FEEDBACK_STORAGE_KEY, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}

/** 查询一条消息的本地标注；缺锚点返回 null。 */
export function getMessageFeedback(
  sessionId: unknown,
  stepId: unknown,
  storage: Storage | null | undefined,
): MessageFeedback | null {
  const key = messageFeedbackKey(sessionId, stepId);
  if (!key) return null;
  return readMessageFeedback(storage)[key] ?? null;
}

/**
 * 点击一次：同档取消（null）、异档切换、新档写入。
 * 返回**新值**（null 表示取消或无副作用）；写盘失败一律返回 null。
 */
export function setMessageFeedback(
  sessionId: unknown,
  stepId: unknown,
  value: MessageFeedback,
  storage: Storage | null | undefined,
): MessageFeedback | null {
  const key = messageFeedbackKey(sessionId, stepId);
  if (!key || !storage || (value !== 'up' && value !== 'down')) return null;
  const records = readMessageFeedback(storage);
  const previous = records[key] ?? null;
  if (previous === value) {
    delete records[key];
  } else {
    if (!records[key]) {
      const keys = Object.keys(records);
      if (keys.length >= MESSAGE_FEEDBACK_MAX_RECORDS) {
        const drop = keys.length - MESSAGE_FEEDBACK_MAX_RECORDS + 1;
        for (let i = 0; i < drop; i += 1) delete records[keys[i]];
      }
    }
    records[key] = value;
  }
  return writeMessageFeedback(storage, records) ? (previous === value ? null : value) : null;
}

/** renderer 侧安全取 localStorage；无 window / 访问被拒时回落 null。 */
export function getMessageFeedbackStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}
