import { useEffect, useState } from 'react';
import { usersApi, type User } from '../../api/users';

/** 拉取内部用户清单（选人下拉候选）；失败回落空列表。 */
export function useScheduleUsers() {
  const [users, setUsers] = useState<User[]>([]);
  useEffect(() => {
    usersApi
      .listAll()
      .then(setUsers)
      .catch(() => setUsers([]));
  }, []);
  return users;
}

/** 成员 id → 展示名（覆盖列表 / 值班人渲染用）。 */
export function userLabel(users: User[], userId: number): string {
  const u = users.find((x) => x.id === userId);
  return u ? `${u.username} (${u.id})` : `#${userId}`;
}
