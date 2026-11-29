import { Navigate } from 'react-router-dom';
import { useAuthStore } from '../store/auth';
import { homePathForRole } from '../routes/route-registry';

/**
 * 登录后的默认落地页：工作台是业务入口，对全角色可见。
 *
 * role 由 GET /auth/profile 异步补齐，旧实现用骨架屏等 profile 回来才跳，
 * 造成「token 在但 role 未定 → 2.8s 骨架 → 6.5s 才 Navigate」的双跳。
 * 现在 token 存在即跳 /workbench（homePathForRole 对 ADMIN/USER 统一返回），
 * 无 token 才走登录页；profileError 也兜底到 /workbench，不再阻塞。
 */
export function RoleHomeRedirect() {
  const { token } = useAuthStore();
  if (!token) return <Navigate to="/login" replace />;
  return <Navigate to={homePathForRole(undefined)} replace />;
}
