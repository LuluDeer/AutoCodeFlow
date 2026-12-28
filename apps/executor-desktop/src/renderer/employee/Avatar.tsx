/**
 * 同事头像（ADR-054 / v2 原型形态）：员工是「一个人」。
 * 有 avatar URL 用图；没有则按姓名稳定哈希取柔和渐变 + 首字，
 * 不用 emoji、不随机（同一员工每次同色）。图片加载失败回落首字。
 */
import React, { useState } from 'react';
import { cn } from '../ui';

const GRADIENTS = [
  'from-amber-100 to-orange-200/90 text-amber-900 [[data-theme=dark]_&]:from-amber-950 [[data-theme=dark]_&]:to-orange-900/80 [[data-theme=dark]_&]:text-amber-200',
  'from-sky-100 to-blue-200/90 text-sky-900 [[data-theme=dark]_&]:from-sky-950 [[data-theme=dark]_&]:to-blue-900/80 [[data-theme=dark]_&]:text-sky-200',
  'from-emerald-100 to-teal-200/90 text-emerald-900 [[data-theme=dark]_&]:from-emerald-950 [[data-theme=dark]_&]:to-teal-900/80 [[data-theme=dark]_&]:text-emerald-200',
  'from-violet-100 to-purple-200/90 text-violet-900 [[data-theme=dark]_&]:from-violet-950 [[data-theme=dark]_&]:to-purple-900/80 [[data-theme=dark]_&]:text-violet-200',
  'from-rose-100 to-pink-200/90 text-rose-900 [[data-theme=dark]_&]:from-rose-950 [[data-theme=dark]_&]:to-pink-900/80 [[data-theme=dark]_&]:text-rose-200',
  'from-teal-100 to-emerald-200/90 text-teal-900 [[data-theme=dark]_&]:from-teal-950 [[data-theme=dark]_&]:to-emerald-900/80 [[data-theme=dark]_&]:text-teal-200',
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
            'flex items-center justify-center rounded-full bg-gradient-to-br font-semibold ring-1 ring-border-subtle',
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
