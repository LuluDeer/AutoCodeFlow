/**
 * R39：第三方应用授权同意页（/oauth/authorize）。
 *
 * 用户在这里看到「某某应用请求：读我的执行日志、触发我的任务」，点允许/拒绝；
 * 没有这一页，授权码流程就是一条没人能走的空管道。
 *
 * 三条口径：
 *  ① 权限文案**只用后端给的 label**：前端不维护权限词表，否则新增 scope 时会出现
 *    「后端放开、前端显示原始 key」的错位；
 *  ② 失败一律 fail-closed：应用不存在/已吊销/回调地址不符/授权方式不支持/权限越界/
 *    PKCE 缺失时只说明原因，
 *    **不渲染允许按钮**，不给用户「强行继续」的入口；
 *  ③ 决定提交成功后交给浏览器整页跳转（window.location.assign），不在 SPA 内
 *    push 路由——回跳地址属于第三方域，必须离开本站。
 */
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Alert, Button, Card, Space, Typography } from 'antd';
import { appAuthzApi, type AuthorizeView, type DecisionBody } from './api';
import { getErrMsg } from '../../utils/error';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';

const { Text, Title } = Typography;

/**
 * 查询串解析结果。
 *
 * 'missing' 与 'pkce' 分开：前者是应用拼错了链接，后者是应用没按平台要求接入
 * PKCE——两种原因该给不同的动作指引（改链接 vs 改接入实现），合并成一句就白说了。
 */
type ConsentQuery =
  | { ok: false; reason: 'missing' | 'pkce' }
  | {
      ok: true;
      clientId: string;
      redirectUri: string;
      responseType: string;
      scope: string;
      state?: string;
      codeChallenge: string;
      codeChallengeMethod: string;
    };

type ConsentState =
  | { status: 'loading' }
  | { status: 'error'; code: string | null; message: string }
  | { status: 'ready'; view: AuthorizeView };

function readConsentQuery(params: URLSearchParams): ConsentQuery {
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const scope = params.get('scope') ?? '';
  if (!clientId || !redirectUri || !scope) return { ok: false, reason: 'missing' };
  const codeChallenge = params.get('code_challenge') ?? '';
  const codeChallengeMethod = params.get('code_challenge_method') ?? '';
  // 平台只接受 S256：缺挑战或缺方法都按 PKCE 不合规处理，不先发一次注定失败的
  // 请求再让后端报错——少一次网络往返，且失败原因更准确。
  if (!codeChallenge || codeChallengeMethod !== 'S256') return { ok: false, reason: 'pkce' };
  return {
    ok: true,
    clientId,
    redirectUri,
    responseType: params.get('response_type') ?? 'code',
    scope,
    state: params.get('state') ?? undefined,
    codeChallenge,
    codeChallengeMethod,
  };
}

/** 后端错误体（拦截器 reject 的就是响应体本身）：顶层 errorCode 决定文案分支。 */
function errorCodeOf(err: unknown): string | null {
  if (err === null || typeof err !== 'object') return null;
  const code = (err as { errorCode?: unknown }).errorCode;
  return typeof code === 'string' && code ? code : null;
}

/**
 * 错误码 → 人话。已知码各给一句具体原因；未登记的码回落服务端文案（i18n 的
 * err.* 字典由后端 catalog 生成，新码在上线窗口里查不到，此时不能显示裸码）。
 */
function consentErrorText(t: TFunction, code: string | null, message: string): string {
  switch (code) {
    case 'APP_CLIENT_NOT_FOUND':
      return t('appAuthz.consent.errClientNotFound');
    case 'APP_CLIENT_REVOKED':
      return t('appAuthz.consent.errClientRevoked');
    case 'OAUTH_SCOPE_DENIED':
      return t('appAuthz.consent.errScopeDenied');
    case 'OAUTH_PKCE_REQUIRED':
      return t('appAuthz.consent.errPkceRequired');
    case 'OAUTH_REDIRECT_URI_MISMATCH':
      return t('appAuthz.consent.errRedirectMismatch');
    case 'OAUTH_UNSUPPORTED_RESPONSE_TYPE':
      return t('appAuthz.consent.errResponseType');
    case 'VALIDATION_FAILED':
      return t('appAuthz.consent.errValidation');
    default:
      return message || t('appAuthz.consent.errGeneric');
  }
}

function ScopeList({ view }: { view: AuthorizeView }) {
  return (
    <ul data-testid="consent-scope-list" style={{ margin: '8px 0 0', paddingInlineStart: 20 }}>
      {view.scopes.map((scope) => (
        <li key={scope.key} data-testid={`consent-scope-${scope.key}`}>
          {scope.label}
        </li>
      ))}
    </ul>
  );
}

/** 风险提示：后端 riskNotes 逐条列出（如「可读取执行日志」），前端不加工措辞。 */
function RiskNotes({ notes }: { notes: string[] }) {
  const { t } = useTranslation();
  if (notes.length === 0) return null;
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginTop: 16 }}
      data-testid="consent-risk-notes"
      title={t('appAuthz.consent.riskTitle')}
      description={
        <ul style={{ margin: 0, paddingInlineStart: 20 }}>
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      }
    />
  );
}

export default function AppAuthorizeConsentPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  // 用序列化串做记忆键：URLSearchParams 实例每次渲染都是新对象，直接进依赖会
  // 让 effect 反复重跑（重发 GET，且每次都换 AbortController）。
  const queryKey = params.toString();
  const query = useMemo(() => readConsentQuery(new URLSearchParams(queryKey)), [queryKey]);
  const [state, setState] = useState<ConsentState>({ status: 'loading' });
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null);
  const [submitError, setSubmitError] = useState<{ code: string | null; message: string } | null>(null);

  useEffect(() => {
    if (!query.ok) return;
    const controller = new AbortController();
    setState({ status: 'loading' });
    appAuthzApi
      .loadConsent(
        {
          clientId: query.clientId,
          redirectUri: query.redirectUri,
          responseType: query.responseType,
          scope: query.scope,
          state: query.state,
          codeChallenge: query.codeChallenge,
          codeChallengeMethod: query.codeChallengeMethod,
        },
        controller.signal,
      )
      .then((view) => {
        if (!controller.signal.aborted) setState({ status: 'ready', view });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: 'error', code: errorCodeOf(err), message: getErrMsg(err) });
      });
    return () => controller.abort();
  }, [query]);

  const submit = async (view: AuthorizeView, decision: 'allow' | 'deny') => {
    if (!query.ok) return;
    setSubmitting(decision);
    setSubmitError(null);
    const body: DecisionBody = {
      clientId: view.clientId,
      redirectUri: view.redirectUri,
      scopes: view.scopes.map((scope) => scope.key),
      state: query.state,
      codeChallenge: query.codeChallenge,
      decision,
    };
    try {
      const { redirectTo } = await appAuthzApi.submitDecision(body);
      // 回跳地址属于第三方域：必须整页跳转，SPA 路由接不住站外地址。
      window.location.assign(redirectTo);
    } catch (err: unknown) {
      setSubmitError({ code: errorCodeOf(err), message: getErrMsg(err) });
    } finally {
      setSubmitting(null);
    }
  };

  const header = (
    <PageHeader title={t('appAuthz.consent.title')} description={t('appAuthz.consent.subtitle')} />
  );

  if (!query.ok) {
    return (
      <PageCanvas testId="app-authorize-consent">
        {header}
        <Card variant="borderless" style={{ maxWidth: 640 }}>
          <Alert
            type="error"
            showIcon
            data-testid="consent-invalid"
            title={t('appAuthz.consent.invalidTitle')}
            description={
              query.reason === 'pkce'
                ? t('appAuthz.consent.missingPkce')
                : t('appAuthz.consent.missingParams')
            }
          />
        </Card>
      </PageCanvas>
    );
  }

  return (
    <PageCanvas testId="app-authorize-consent">
      {header}
      <Card variant="borderless" style={{ maxWidth: 640 }}>
        {state.status === 'loading' && (
          <LoadingState ariaLabel={t('appAuthz.consent.loading')} />
        )}

        {state.status === 'error' && (
          <Alert
            type="error"
            showIcon
            data-testid="consent-error"
            title={t('appAuthz.consent.errorTitle')}
            description={consentErrorText(t, state.code, state.message)}
          />
        )}

        {state.status === 'ready' && (
          <>
            <Title level={2} style={{ marginBottom: 4 }}>
              {state.view.appName}
            </Title>
            <Text type="secondary">{t('appAuthz.consent.requestLine', { app: state.view.appName })}</Text>
            <Text strong style={{ display: 'block', marginTop: 16 }}>
              {t('appAuthz.consent.scopesTitle')}
            </Text>
            <ScopeList view={state.view} />
            <RiskNotes notes={state.view.riskNotes} />

            {submitError && (
              <Alert
                type="error"
                showIcon
                style={{ marginTop: 16 }}
                data-testid="consent-submit-error"
                title={t('appAuthz.consent.submitFailTitle')}
                description={consentErrorText(t, submitError.code, submitError.message)}
              />
            )}

            <Space style={{ marginTop: 24 }}>
              <Button
                type="primary"
                data-testid="consent-allow"
                loading={submitting === 'allow'}
                disabled={submitting !== null}
                onClick={() => void submit(state.view, 'allow')}
              >
                {t('appAuthz.consent.allow')}
              </Button>
              <Button
                data-testid="consent-deny"
                loading={submitting === 'deny'}
                disabled={submitting !== null}
                onClick={() => void submit(state.view, 'deny')}
              >
                {t('appAuthz.consent.deny')}
              </Button>
            </Space>
          </>
        )}
      </Card>
    </PageCanvas>
  );
}
