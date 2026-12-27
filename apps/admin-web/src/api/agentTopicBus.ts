/**
 * Agent Topic Bus API client (`/api/agent-topic-bus`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/agent-topic-bus/agentTopicBusTypes.ts` and are re-exported strictly via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  PUBLISH_TOPIC_OUTCOMES,
  SIMULATE_SUBSCRIPTION_OUTCOMES,
  TOPIC_DEFAULT_COOLDOWN_SEC,
  TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
  TOPIC_FILTER_OPS,
  TOPIC_MAX_CASCADE_DEPTH,
  TOPIC_MAX_COOLDOWN_SEC,
  TOPIC_MAX_FILTER_RULES,
  TOPIC_MAX_LENGTH,
  TOPIC_MIN_CASCADE_DEPTH,
  TOPIC_PATTERN_PRESETS,
  TOPIC_SESSION_STRATEGIES,
  TOPIC_TARGET_KINDS,
  type AgentTopicSubscriptionListResponse,
  type AgentTopicSubscriptionView,
  type CreateAgentTopicSubscriptionPayload,
  type DeleteAgentTopicSubscriptionResponse,
  type ListAgentTopicSubscriptionsQuery,
  type PublishTopicEventPayload,
  type PublishTopicEventResponse,
  type PublishTopicOutcome,
  type PublishTopicResultItem,
  type SimulateSubscriptionOutcome,
  type SimulateTopicSubscriptionPayload,
  type SimulateTopicSubscriptionResponse,
  type TopicFilterOp,
  type TopicFilterRule,
  type TopicFilterRuleEvaluation,
  type TopicSessionStrategy,
  type TopicTargetKind,
  type UpdateAgentTopicSubscriptionPayload,
} from '../pages/agent-topic-bus/agentTopicBusTypes';

export {
  PUBLISH_TOPIC_OUTCOMES,
  SIMULATE_SUBSCRIPTION_OUTCOMES,
  TOPIC_DEFAULT_COOLDOWN_SEC,
  TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
  TOPIC_FILTER_OPS,
  TOPIC_MAX_CASCADE_DEPTH,
  TOPIC_MAX_COOLDOWN_SEC,
  TOPIC_MAX_FILTER_RULES,
  TOPIC_MAX_LENGTH,
  TOPIC_MIN_CASCADE_DEPTH,
  TOPIC_PATTERN_PRESETS,
  TOPIC_SESSION_STRATEGIES,
  TOPIC_TARGET_KINDS,
};

export type {
  AgentTopicSubscriptionListResponse,
  AgentTopicSubscriptionView,
  CreateAgentTopicSubscriptionPayload,
  DeleteAgentTopicSubscriptionResponse,
  ListAgentTopicSubscriptionsQuery,
  PublishTopicEventPayload,
  PublishTopicEventResponse,
  PublishTopicOutcome,
  PublishTopicResultItem,
  SimulateSubscriptionOutcome,
  SimulateTopicSubscriptionPayload,
  SimulateTopicSubscriptionResponse,
  TopicFilterOp,
  TopicFilterRule,
  TopicFilterRuleEvaluation,
  TopicSessionStrategy,
  TopicTargetKind,
  UpdateAgentTopicSubscriptionPayload,
};

function pruneQueryParams(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

/** `GET /agent-topic-bus/subscriptions` — list declarative topic subscriptions. */
export function listAgentTopicSubscriptions(
  query: ListAgentTopicSubscriptionsQuery = {},
  signal?: AbortSignal,
): Promise<AgentTopicSubscriptionListResponse> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    enabled: query.enabled,
    targetKind: query.targetKind,
    topicPattern: query.topicPattern,
    limit: query.limit,
    offset: query.offset,
  });
  return client.get<AgentTopicSubscriptionListResponse>(
    '/agent-topic-bus/subscriptions',
    { params, signal },
  );
}

/** `POST /agent-topic-bus/subscriptions` — create topic subscription (ADMIN). */
export function createAgentTopicSubscription(
  payload: CreateAgentTopicSubscriptionPayload,
): Promise<AgentTopicSubscriptionView> {
  return client.post<AgentTopicSubscriptionView>(
    '/agent-topic-bus/subscriptions',
    payload,
  );
}

/** `PATCH /agent-topic-bus/subscriptions/:id` — update topic subscription (ADMIN). */
export function updateAgentTopicSubscription(
  id: string,
  payload: UpdateAgentTopicSubscriptionPayload,
): Promise<AgentTopicSubscriptionView> {
  return client.patch<AgentTopicSubscriptionView>(
    `/agent-topic-bus/subscriptions/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `DELETE /agent-topic-bus/subscriptions/:id` — delete topic subscription (ADMIN). */
export function deleteAgentTopicSubscription(
  id: string,
): Promise<DeleteAgentTopicSubscriptionResponse> {
  return client.delete<DeleteAgentTopicSubscriptionResponse>(
    `/agent-topic-bus/subscriptions/${encodeURIComponent(id)}`,
  );
}

/** `POST /agent-topic-bus/publish` — publish event or run dry-run fanout evaluation. */
export function publishAgentTopicEvent(
  payload: PublishTopicEventPayload,
): Promise<PublishTopicEventResponse> {
  return client.post<PublishTopicEventResponse>(
    '/agent-topic-bus/publish',
    payload,
  );
}

/** `POST /agent-topic-bus/subscriptions/:id/simulate` — zero-side-effect single-subscription simulator. */
export function simulateAgentTopicSubscription(
  id: string,
  payload: SimulateTopicSubscriptionPayload,
): Promise<SimulateTopicSubscriptionResponse> {
  return client.post<SimulateTopicSubscriptionResponse>(
    `/agent-topic-bus/subscriptions/${encodeURIComponent(id)}/simulate`,
    payload,
  );
}

export const agentTopicBusApi = {
  listSubscriptions: listAgentTopicSubscriptions,
  createSubscription: createAgentTopicSubscription,
  updateSubscription: updateAgentTopicSubscription,
  deleteSubscription: deleteAgentTopicSubscription,
  publish: publishAgentTopicEvent,
  simulateSubscription: simulateAgentTopicSubscription,
};
