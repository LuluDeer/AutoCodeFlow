/**
 * W4-5：计划卡与授权范围 API（对齐 admin-api `/agent-plan`）。
 *
 * 归属校验在后端按会话 `createdBy` 收口，前端不重复造权限口径。
 */
import { client } from '../../api/client';

export interface PlanStep {
  title: string;
  detail?: string;
}

export interface PlanScope {
  tools?: string[];
  pathPrefixes?: string[];
  resourceTypes?: string[];
  maxSideEffects?: number;
}

export type PlanCardStatus = 'proposed' | 'approved' | 'exited' | 'rejected';

export interface PlanCard {
  id: string;
  sessionId: string;
  planDigest: string;
  version: number;
  status: PlanCardStatus;
  baseMode: string;
  steps: PlanStep[];
  resources: string[];
  sideEffects: string[];
  allowedScope: PlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
}

export interface PlanGrant {
  cardId: string;
  digest: string;
  version: number;
  allowedScope: PlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
}

export interface ActivePlan {
  card: PlanCard | null;
  grant: PlanGrant | null;
}

export interface EnterPlanBody {
  goal?: string;
  steps?: PlanStep[];
  resources?: string[];
  sideEffects?: string[];
  allowedScope?: PlanScope;
}

export interface ApproveCardBody {
  digest: string;
  allowedScope?: PlanScope;
}

export const planApi = {
  active(sessionId: string): Promise<ActivePlan> {
    return client.get(`/agent-plan/sessions/${sessionId}/active`) as Promise<ActivePlan>;
  },
  enter(sessionId: string, body: EnterPlanBody): Promise<PlanCard> {
    return client.post(`/agent-plan/sessions/${sessionId}/enter`, body) as Promise<PlanCard>;
  },
  exit(sessionId: string): Promise<{ exited: boolean; cardId: string | null }> {
    return client.post(`/agent-plan/sessions/${sessionId}/exit`) as Promise<{
      exited: boolean;
      cardId: string | null;
    }>;
  },
  approve(cardId: string, body: ApproveCardBody): Promise<PlanCard> {
    return client.post(`/agent-plan/cards/${cardId}/approve`, body) as Promise<PlanCard>;
  },
  reject(cardId: string): Promise<PlanCard> {
    return client.post(`/agent-plan/cards/${cardId}/reject`) as Promise<PlanCard>;
  },
};
