/** 会话标题来源：模型生成 / 首条用户文本截断 / 用户手工设置（钉住不再覆盖）。 */
export const SESSION_TITLE_SOURCES = ["auto", "fallback", "user"] as const;

export type SessionTitleSource = (typeof SESSION_TITLE_SOURCES)[number];

/** 与 `agent_sessions.title` 的 varchar(255) 列宽一致。 */
export const SESSION_TITLE_MAX_LENGTH = 255;

/** 降级标题：首条用户文本截断到前 30 字。 */
export const SESSION_TITLE_FALLBACK_LENGTH = 30;
