/**
 * 同事头像（ADR-054 / v2 原型形态）：员工是「一个人」。
 * 有 avatar URL 用图；没有则按姓名稳定哈希取柔和渐变 + 首字，
 * 不用 emoji、不随机（同一员工每次同色）。图片加载失败回落首字。
 */
import React, { useState } from 'react';
import { cn } from '../ui';

const GRADIENTS = [
  'from-amber-200 to-orange-300 text-amber-900',
  'from-sky-200 to-blue-300 text-sky-900',
  'from-emerald-200 to-teal-300 text-emerald-900',
  'from-violet-200 to-purple-300 text-violet-900',
  'from-rose-200 to-pink-300 text-rose-900',
  'from-lime-200 to-green-300 text-lime-900',
] as const;

function gradientFor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return GRADIENTS[hash % GRADIENTS.length];
}

export default function EmployeeAvatar({
  name,
  avatar,
  size = 'md',
  presence,
}: {
  name: string;
  avatar?: string | null;
  size?: 'sm' | 'md' | 'lg';
  /** 仅在有真实依据时传（如会话运行中）；无数据不伪造在线状态。 */
  presence?: 'busy' | 'waiting' | null;
}): React.JSX.Element {
  const [imgFailed, setImgFailed] = useState(false);
  const sizeClass = size === 'lg' ? 'size-11 text-ui-base' : size === 'sm' ? 'size-7 text-ui-xs' : 'size-10 text-ui-sm';
  return (
    <span className="relative shrink-0" aria-hidden="true">
      {avatar && !imgFailed ? (
        <img
          src={avatar}
          alt=""
          onError={() => setImgFailed(true)}
          className={cn(sizeClass, 'rounded-full object-cover ring-1 ring-border-subtle')}
        />
      ) : (
        <span
          className={cn(
            sizeClass,
            'flex items-center justify-center rounded-full bg-gradient-to-br font-semibold ring-1 ring-black/5',
            gradientFor(name),
          )}
        >
          {name.slice(0, 1)}
        </span>
      )}
      {presence ? (
        <span
          className={cn(
            'absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-surface',
            presence === 'busy' ? 'animate-pulse bg-info' : 'bg-warning',
          )}
        />
      ) : null}
    </span>
  );
}
