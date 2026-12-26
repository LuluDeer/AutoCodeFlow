export { AgentFollowupsModule } from "./agent-followups.module";
export { AgentFollowupsController } from "./agent-followups.controller";
export { AgentFollowupTodosService } from "./agent-followup-todos.service";
export { AgentSelfWakeService } from "./agent-self-wake.service";
export {
  AgentFollowupTodo,
  AGENT_FOLLOWUP_ASSIGNEE_KINDS,
  AGENT_FOLLOWUP_TODO_STATUSES,
  type AgentFollowupAssigneeKind,
  type AgentFollowupTodoStatus,
} from "./entities/agent-followup-todo.entity";
export {
  AgentFollowupTodoDismissal,
  AGENT_FOLLOWUP_DISMISSAL_REASONS,
  type AgentFollowupDismissalReason,
} from "./entities/agent-followup-todo-dismissal.entity";
export {
  AgentSessionWake,
  AGENT_SESSION_WAKE_STATUSES,
  type AgentSessionWakeStatus,
} from "./entities/agent-session-wake.entity";
export {
  AGENT_FOLLOWUPS_ERROR_CODES,
  followupError,
  type AgentFollowupsErrorCode,
} from "./agent-followups.errors";
export {
  HANDOVER_DEDUPE_DAYS,
  HANDOVER_DEDUPE_WINDOW_MS,
  DISMISSAL_DEDUPE_DAYS,
  DISMISSAL_DEDUPE_WINDOW_MS,
  MIN_WAKE_DELAY_MS,
  MAX_WAKE_DELAY_MS,
  MAX_OPEN_WAKES_PER_SESSION,
  MAX_WAKE_RELAYS,
  MAX_WAKE_NOTE_LENGTH,
  FOLLOWUP_TODO_WRITE_GUARD_RESOURCE,
  SESSION_WAKE_WRITE_GUARD_RESOURCE,
  isStrictHttpsUrl,
  normalizeHttpsLinkUrl,
  buildHandoverPrefillPrompt,
} from "./agent-followups.util";
export * from "./dto/agent-followup-todo.dto";
export * from "./dto/agent-session-wake.dto";
