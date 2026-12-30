import { Application } from "./entities/application.entity";

/** Mirror of NotificationConfigService.SECRET_FIELD_RE — kept local so
 *  the application module has no cross-module coupling on a private
 *  field naming rule. */
export const APPLICATION_SECRET_FIELD_RE = /pass|secret|token|api[_-]?key/i;

/** QA1: mask secret-class keys of an arbitrary env record for HTTP read
 *  surfaces — shared by the application surface above and the deployment /
 *  version-snapshot surfaces (deployment.env, relations.application.env,
 *  snapshot.env) so the same secrets cannot leak through a sibling read
 *  path while this one is masked. */
export function maskEnvSecretsForRead(
  env: Record<string, string> | null | undefined,
): Record<string, string> | null | undefined {
  if (!env || typeof env !== "object") return env;
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    masked[k] = APPLICATION_SECRET_FIELD_RE.test(k) ? "***" : v;
  }
  return masked;
}

/** SENSITIVE-READ: 凭据防线在 HTTP 出站口收口——除 env 的 secret 类键外，
 *  还丢弃 webhookSecret（select:false 的 HMAC 密钥）。 */
export function maskApplicationReadSurface(app: Application): Application {
  const { webhookSecret: _unusedSecret, ...rest } = app as Application & {
    webhookSecret?: string | null;
  };
  void _unusedSecret;
  if (!app.env || typeof app.env !== "object") return rest as Application;
  return { ...rest, env: maskEnvSecretsForRead(app.env) as any } as Application;
}

/**
 * R1: the admin form round-trips the masked read surface, so an untouched
 * secret-class key comes back as the '***' sentinel. Writing that sentinel
 * over the saved raw value would destroy the secret — same reason
 * NotificationConfigService.updateChannel skips isMaskedEcho entries.
 * Keep the saved raw value for any incoming '***' on a secret-class key;
 * everything else passes through.
 */
export function mergeMaskedEnvEcho(
  saved: Record<string, string> | null | undefined,
  incoming: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...incoming };
  for (const [k, v] of Object.entries(merged)) {
    if (
      v === "***" &&
      APPLICATION_SECRET_FIELD_RE.test(k) &&
      saved &&
      Object.prototype.hasOwnProperty.call(saved, k)
    ) {
      merged[k] = saved[k];
    }
  }
  return merged;
}
