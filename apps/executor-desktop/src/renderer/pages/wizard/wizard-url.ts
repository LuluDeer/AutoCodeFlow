/**
 * 向导第 2 步 Admin API 地址的内联校验（纯函数，无 React / Electron）。
 *
 * WZ-04：原实现只在完成页保存时才由主进程报「adminApiUrl 必须是绝对
 * http(s) URL」，错误远离字段且暴露内部键名。这里在字段层先挡住明显非法的
 * 输入；**私网/回环地址是本地中台场景，必须放行**（主进程的 SSRF 拦截只在
 * 「未保存目标」的连接测试路径，保存语义允许私网）。
 *
 * 与主进程 security-policy.ts 的 validateAdminApiUrl 保持同一组硬约束
 * （http/https、有主机、无 userinfo/query/hash），但**不复制**元数据地址
 * 黑名单——那条仍由主进程保存闸兜底，渲染层只负责「字段格式」反馈。
 */

export type AdminUrlProblem = 'empty' | 'invalid' | 'userinfo' | 'queryHash';

export type AdminUrlVerdict =
  | { ok: true; value: string }
  | { ok: false; problem: AdminUrlProblem };

export function checkAdminApiUrl(raw: unknown): AdminUrlVerdict {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') return { ok: false, problem: 'empty' };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, problem: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, problem: 'invalid' };
  }
  if (url.hostname === '') return { ok: false, problem: 'invalid' };
  if (url.username !== '' || url.password !== '') {
    return { ok: false, problem: 'userinfo' };
  }
  if (url.search !== '' || url.hash !== '') {
    return { ok: false, problem: 'queryHash' };
  }
  return { ok: true, value: text };
}
