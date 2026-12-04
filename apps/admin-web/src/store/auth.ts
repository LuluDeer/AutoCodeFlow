import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { components } from '../types/generated/api-types';

export interface AuthUser {
  id: number;
  username: string;
  email?: string;
  role?: string;
  /**
   * R138-A1 / WEB-TYPE-FIELD-DRIFT：两步验证开关（GET /auth/profile 的增量字段，
   * 生成契约见 UserResponseDto.totpEnabled——AuthProfileDto 未单独声明该列）。
   *
   * 它是**服务端状态**，不是本地 UI 开关：安全设置页的 TOTP 卡片据此决定渲染
   * 「开始绑定」还是「关闭入口」。字段类型从生成 schema 派生后，页面可直接读
   * `user.totpEnabled`，无需类型逃逸断言；enable/disable 成功仍以服务端确认值
   * 回写 store，构成闭环。
   */
  totpEnabled?: components['schemas']['UserResponseDto']['totpEnabled'];
}

/**
 * R5 角色门控：ADMIN-only 路由/操作统一以此判断。
 * role 值来自后端 GET /auth/profile 返回的 AuthUser.role（'admin' | 'user'）；
 * role 缺失（旧 localStorage 数据、profile 尚未拉取）时按非 ADMIN 处理。
 */
export const isAdminUser = (user: AuthUser | null | undefined): boolean =>
  user?.role === 'admin';

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: AuthUser | null;
  _hasHydrated: boolean;
  /**
   * UX-07（本轮体验审查）：profile 拉取的**失败**信号。
   *
   * 此前 MainLayout 的 profile 同步是 `.catch(() => undefined)`——失败被完全
   * 吞掉，而 `user.role` 保持 undefined。RequireAdmin 只有「role 未知 → 转圈」
   * 一种呈现，于是管理员刷新 /users、/audit 等页时若 profile 请求失败
   * （token 边缘态 / 网络抖动），页面**永久转圈**：既无 403、也无错误提示和
   * 重试按钮，只能手动改地址栏离开。
   *
   * 现在把失败如实记录下来，让 RequireAdmin 能区分「加载中」与「加载失败」。
   * 存 message 而非 boolean，便于把真实原因显示给用户。
   */
  profileError: string | null;
  setToken: (token: string) => void;
  setRefreshToken: (refreshToken: string) => void;
  setAuth: (token: string, refreshToken: string, user: AuthUser) => void;
  setUser: (user: AuthUser) => void;
  setProfileError: (message: string | null) => void;
  logout: () => void;
  setHasHydrated: (state: boolean) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
      user: null,
      _hasHydrated: false,
      profileError: null,
      setToken: (token) => set({ token }),
      setRefreshToken: (refreshToken) => set({ refreshToken }),
      setAuth: (token, refreshToken, user) =>
        set({ token, refreshToken, user, profileError: null }),
      // 拉取成功即清掉上一次的失败标记（重试成功后不该还显示错误）。
      setUser: (user) => set({ user, profileError: null }),
      setProfileError: (message) => set({ profileError: message }),
      logout: () => { set({ token: null, refreshToken: null, user: null, profileError: null }); },
      setHasHydrated: (state) => set({ _hasHydrated: state }),
    }),
    {
      name: 'autoflow-auth',
      storage: createJSONStorage(() => localStorage),
      // F-06（DEEP_REVIEW @0ef3bbe）：现状注释（不改运行时行为）——token 与
      // refreshToken 均持久化在 localStorage，页面刷新后的首个请求即可携带有效
      // Authorization 头，无需先走一次 refresh 往返；access token 短效，
      // 过期仍由 401→refresh 链路兜底。
      // 安全权衡：localStorage 可被 XSS 读取（token/refreshToken 泄露面大于
      // HttpOnly Cookie）。后续方向：迁移到 HttpOnly Cookie（Set-Cookie + CSRF
      // 防护，后端 /auth/refresh 改读 Cookie），前端仅保留非敏感 user 摘要；
      // 该迁移涉及 admin-api 认证链路，不在本次前端注释修正范围内。
      partialize: (state) => ({ token: state.token, refreshToken: state.refreshToken, user: state.user }),
      onRehydrateStorage: () => (state, error) => {
        // 成功路径：state 是 merge 后的当前 store，开门放行路由守卫。
        state?.setHasHydrated(true);
        // 失败路径（getItem / JSON.parse / migrate 抛错）：zustand 用
        // (undefined, error) 调本回调，上面的 state?. 是 no-op——_hasHydrated
        // 会永久停在 false，PrivateRoute 的 hydration fallback 永不退出（白屏）。
        // 这里用 store 实例兜底开门：失败时内存里本就是未登录初始态，交给
        // PrivateRoute 正常跳 /login，比永久骨架屏更可恢复。
        // queueMicrotask 确保 create() 返回、useAuthStore 已初始化后再访问。
        if (error) {
          queueMicrotask(() => {
            try {
              useAuthStore.setState({ _hasHydrated: true });
            } catch {
              /* store 尚未初始化时不再兜底，避免异常掩盖原始 rehydrate 错误 */
            }
          });
        }
      },
    },
  ),
);
