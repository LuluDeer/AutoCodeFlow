import { Form, Input, Button, Alert, theme } from 'antd';
import type { InputRef } from 'antd';
import { message } from '../utils/toast';
import { UserOutlined, LockOutlined, ApartmentOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi } from '../api/auth';
// AUTH-04：SSO 整页跳转需与 axios client 同源 base（不走 client 实例）
import { getApiBaseUrl } from '../api/client';
import { useAuthStore, type AuthUser } from '../store/auth';
import { readLoginRedirect, saveSsoEmployeeReturn } from '../routes/login-return';
import { homePathForRole } from '../routes/route-registry';
import { getErrMsg } from '../utils/error';
// UX-AUDIT：SSO 可用性探测（含失败提示/重试）外提为 hook，守住本函数体行数天花板。
import { useSsoStatus } from '../hooks/useSsoStatus';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
// SEC-03：TOTP 第二步表单外提为独立子组件（含验证失败清码 + 返回重新登录出口）
import LoginTotpStep from './login/LoginTotpStep';
// BRAND（2026-11-02）：登录页的品牌位用狐狸（产品形象），不再用绿方块 + 闪电。
import BrandFox from '../components/BrandFox';
// D-P2-16（设计审计）：品牌渐变唯一事实源——与 MainLayout 用户头像同源，
// 登录页品牌位从此只消费 token，不再内联渐变字面量。
import { BRAND_GRADIENT } from '../theme/tokens';
// P1-9：页脚版本号由构建期注入（单一事实源 version.txt），见 src/version.ts。
import { APP_VERSION } from '../version';
import './login/login.css';

function beginSsoLogin() {
  saveSsoEmployeeReturn(readLoginRedirect(window.location.search));
  window.location.href = `${getApiBaseUrl()}/auth/oidc/login`;
}

export default function LoginPage() {
  const nav = useNavigate();
  // UI-10：文案走 i18n key，中英切换即时生效（示范页；全站逐步迁移）
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const { setAuth, setHasHydrated } = useAuthStore();
  const [loading, setLoading] = useState(false);
  // SEC-03: TOTP 第二步状态——登录第一段返回 totpRequired 后进入动态码输入
  const [totpStage, setTotpStage] = useState(false);
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  // UI-12：登录/验证失败的页内错误块（role=alert）。此前失败只有一闪而过的
  // toast——读屏用户看不到、低视力用户来不及读；页内常驻块可被重复阅读，
  // 动态码失败时接管焦点，密码失败时则让用户直接重输密码。
  const [formError, setFormError] = useState<string | null>(null);
  // SESSION-EXPIRED：client.ts 在 401（刷新也失败）时跳 /login?reason=expired。
  // 初始值即从 URL 读取，故首帧就能看到说明，不会闪一下才出现。
  // 仅认站内受控值 'expired'，其他一律忽略（与 ?redirect= 同款白名单姿态）。
  const [sessionExpired, setSessionExpired] = useState(
    () => new URLSearchParams(window.location.search).get('reason') === 'expired',
  );
  // AUTH-04：SSO 可用性（失败显示常驻说明及重试按钮）。
  const { enabled: ssoEnabled, checkFailed: ssoCheckFailed, retry: retrySsoCheck } = useSsoStatus();
  const errorRef = useRef<HTMLDivElement>(null);
  // P3-3（2026-10-26 审计）：登录失败后清空并聚焦密码框所需——受控清空走
  // Form 实例，聚焦走 InputRef（antd Input.Password ref 即 InputRef 形态）。
  const [form] = Form.useForm<{ username: string; password: string }>();
  const passwordRef = useRef<InputRef>(null);
  // SUBMIT-GUARD：在途期间拦截二次提交（重复点击 / 输入框内回车），避免
  // 同一账号密码或同一动态码被重复 POST；请求结束在 finally 复位。
  const submittingRef = useRef(false);
  useEffect(() => {
    if (!formError) return;
    // P3-3：登录段失败改由 handleLogin catch 聚焦**已清空的密码框**（用户
    // 直接重输），错误内容仍由 role=alert 即时播报，errorRef 不再抢焦点。
    // TOTP 段保持既有「错误块接管焦点」行为。
    if (!totpStage) return;
    errorRef.current?.focus();
  }, [formError, totpStage]);
  const completeLogin = (res: { accessToken?: string; refreshToken?: string; user?: AuthUser }) => {
    if (!res.accessToken || !res.refreshToken) {
      message.error(t('login.credentialsMissing'));
      return;
    }
    setAuth(res.accessToken, res.refreshToken, res.user ?? { id: 0, username: credentials.username });
    // 真登录成功后强制打开 hydration 门：persist 回调若在边缘态失败
    // （localStorage 损坏/同步异常），_hasHydrated 可能仍是 false，
    // PrivateRoute 会停在骨架屏而看不到已建立的会话。这里与 setAuth 同事务开门。
    setHasHydrated(true);
    // 401 登出跳转带 ?redirect=（仅接受站内路径，防开放重定向）——优先回跳原页面；
    // 无 redirect 且 role 已确定时直接按 homePathForRole 落到角色首页；
    // role 未随登录响应返回时先回壳层索引路由，由 MainLayout 拉 /auth/profile，
    // 再由 RoleHomeRedirect 在 role 落定后决定首页，避免把 ADMIN 首帧送进 /workbench。
    const redirect = readLoginRedirect(window.location.search);
    const roleHome = res.user?.role ? homePathForRole(res.user.role) : '/';
    nav(redirect ?? roleHome, { replace: true });
  };

  const handleLogin = async (values: { username: string; password: string }) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true);
    try {
      const res = await authApi.login(values);
      // SEC-03 契约：200 + { totpRequired: true } —— 第二步收集动态码；
      // 未启用 TOTP 用户路径零变化。
      if (res.totpRequired) {
        setCredentials({ username: values.username, password: values.password });
        setFormError(null);
        setTotpStage(true);
        return;
      }
      setFormError(null);
      completeLogin(res);
    } catch (err: unknown) {
      // UI-12：错误落到页内 role=alert 块（替代瞬时 toast）
      setFormError(getErrMsg(err, t('login.badCredentials')));
      // P3-3：失败后清空密码框并聚焦（用户名保留）——错误密码不再留在输入框
      // 里，用户落点即重输位置；错误内容由上方 role=alert 块承载。
      form.setFieldValue('password', '');
      passwordRef.current?.focus();
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  const handleTotpVerify = async (values: { code: string }): Promise<boolean> => {
    if (submittingRef.current) return false;
    submittingRef.current = true;
    setLoading(true);
    try {
      const res = await authApi.verifyLogin({ ...credentials, code: values.code });
      setFormError(null);
      completeLogin(res);
      return true;
    } catch (err: unknown) {
      // UI-12：同上——动态码错误也落到页内 role=alert 块，并返回 false 触发子组件清码
      setFormError(getErrMsg(err, t('login.totpCode.invalid')));
      return false;
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  return (
    <main className="acf-login" style={{ background: 'var(--color-background)' }}>
      <div className="acf-login-panel">
        <header className="acf-login-brand">
          <div className="acf-login-mark" aria-hidden="true">
            <svg viewBox="0 0 400 140" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M-40 34H68Q80 34 80 46V58Q80 70 92 70H308Q320 70 320 58V46Q320 34 332 34H440M-40 106H68Q80 106 80 94V82Q80 70 92 70M308 70Q320 70 320 82V94Q320 106 332 106H440" />
              <circle cx="44" cy="34" r="5" />
              <circle cx="110" cy="70" r="5" />
              <circle cx="290" cy="70" r="5" />
              <circle cx="356" cy="106" r="5" />
            </svg>
            <BrandFox size={96} />
          </div>
          <div>
            <h1>AutoCodeFlow<span aria-hidden="true" style={{ background: BRAND_GRADIENT }} /></h1>
            <p>{t('brand.tagline')}</p>
          </div>
        </header>

        <section className="acf-login-content">
          <h2 id={totpStage ? 'login-form-title-totp' : 'login-form-title'}>
            {totpStage ? t('login.twoFactor') : t('login.account')}
          </h2>
          {totpStage && <p className="acf-login-code-hint" id="login-code-hint">{t('login.totpHint')}</p>}
          {/* SESSION-EXPIRED（本轮审计）：401 且刷新失败时 client.ts 会把用户
              直接重定向到 /login 并带 ?reason=expired。此前该跳转零提示
              （拦截器显式跳过 401 的 toast），用户正在填的表单凭空消失、
              无从判断是会话过期还是系统故障。这里用常驻 info 块说明原因，
              与下方 error 块同属「可重复阅读、不依赖一闪而过的 toast」形态。 */}
          {sessionExpired && (
            <Alert
              type="info"
              showIcon
              title={t('login.sessionExpired')}
              closable
              onClose={() => setSessionExpired(false)}
              style={{ marginBottom: 16 }}
            />
          )}
          {/* UI-12：登录失败常驻错误块（role=alert 由 antd Alert 提供）。
              外层 tabIndex=-1 使其可编程聚焦但不进 Tab 序列，失败时接管焦点。 */}
          <div ref={errorRef} tabIndex={-1} className="acf-login-error">
            {formError && (
              <Alert
                type="error"
                showIcon
                title={formError}
                closable
                onClose={() => setFormError(null)}
                style={{ marginBottom: 16 }}
              />
            )}
          </div>
          {totpStage ? (
            // 两阶段共用页内错误块；子组件只管理动态码输入及验证失败后的清码。
            <LoginTotpStep
              loading={loading}
              onVerify={handleTotpVerify}
              onBackToLogin={() => {
                setTotpStage(false);
                setFormError(null);
              }}
            />
          ) : (
            <Form
              layout="vertical"
              requiredMark={false}
              form={form}
              onFinish={handleLogin}
              onFinishFailed={({ errorFields }) => {
                if (errorFields.length) form.focusField(errorFields[0].name);
              }}
              size="large"
              aria-labelledby="login-form-title"
            >
              <Form.Item
                name="username"
                label={t('login.username')}
                rules={[{ required: true, message: t('login.username.required') }]}
              >
                <Input
                  prefix={<UserOutlined style={{ color: token.colorTextTertiary }} />}
                  placeholder={t('login.username.placeholder')}
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  autoComplete="username"
                  aria-label={t('login.username.aria')}
                />
              </Form.Item>

              <Form.Item
                name="password"
                label={t('login.password')}
                rules={[{ required: true, message: t('login.password.required') }]}
              >
                <Input.Password
                  ref={passwordRef}
                  prefix={<LockOutlined style={{ color: token.colorTextTertiary }} />}
                  placeholder={t('login.password.placeholder')}
                  autoComplete="current-password"
                  aria-label={t('login.password.aria')}
                />
              </Form.Item>

              <Button
                type="primary"
                htmlType="submit"
                block
                loading={loading}
                // 在途期间原生禁用：antd loading 只抑制点击、不下发 disabled，
                // 输入框内回车仍可触发表单提交；disabled 与 loading 双保险，
                // 配合 submittingRef 拦截重复 POST。
                disabled={loading}
                aria-busy={loading} // A11Y: antd loading 无 aria-busy，读屏无「忙」提示
              >
                {t('login.submit')}
              </Button>
            </Form>
          )}

          {/* AUTH-04：SSO 入口——仅后端启用 OIDC 且非 TOTP 第二步时展示。
              整页跳转（非 axios）：回调是 302 链，token 经 #fragment 回传 */}
          {!totpStage && ssoEnabled && (
            <div className="acf-login-secondary">
              <Button
                block
                data-testid="login-sso"
                icon={<ApartmentOutlined aria-hidden="true" />}
                onClick={beginSsoLogin}
              >
                {t('login.sso')}
              </Button>
            </div>
          )}
          {!totpStage && ssoCheckFailed && (
            <div className="acf-login-secondary">
              <p role="status">{t('login.ssoCheckFailed')}</p>
              <Button type="link" data-testid="login-sso-retry" onClick={retrySsoCheck}>
                {t('login.ssoRetry')}
              </Button>
            </div>
          )}

          {!totpStage && <p className="acf-login-help">{t('login.forgotHint')}</p>}
        </section>
      </div>
      <footer>
        {APP_VERSION
          ? `AutoCodeFlow v${APP_VERSION} · ${t('brand.edition')}`
          : `AutoCodeFlow · ${t('brand.edition')}`}
      </footer>
    </main>
  );
}
