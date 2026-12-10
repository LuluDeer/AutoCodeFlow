/**
 * LANG-ERR-01：后端**错误码 → 本地化文案**链路的守卫。
 *
 * ## 为什么这个测试必须存在
 *
 * 这条链路是「用户配置了哪个语言就展示哪个语言」这句产品要求**唯一**的兑现点。
 * 它的失效形态全部是**静默**的：
 *   · 缺 `err.<CODE>` 词条 → i18next 缺失 key 时**不抛错**，会把 key 原样返回，
 *     于是用户读到的不是文案而是 `err.EXECUTOR_NOT_FOUND` 这种**标识符**
 *     （界面看起来坏了，构建与测试却全绿——本仓 i18n-source-guard 记录过同类
 *     生产故障）；
 *   · 忘了按码翻译、直接透传后端 `message` → 英文用户永远看到中文报错，
 *     而 zh 用户完全正常，本地化在那一格悄悄失效却无人察觉。
 *
 * 故这里钉的不是"函数被调用过"，而是**用户实际读到什么字符串**：同一个码在
 * zh / en 两种语言下必须渲染出各自语言的文案，且未登记的码必须
 * **回落服务端文案而不是裸码**。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import {
  getErrMsg,
  translateByErrorCode,
  translateEmployeeQuotaError,
  neutralizeI18nNesting,
} from '../utils/error';

/** 造一个 axios 风格的错误对象（getErrMsg 的真实入参形态）。 */
function axiosErr(data: Record<string, unknown>): Error {
  const e = new Error('Request failed with status code 404');
  (e as unknown as { response: { data: unknown } }).response = { data };
  return e;
}

describe('LANG-ERR-01 错误码 → 本地化文案', () => {
  beforeEach(async () => {
    await setLanguage('zh');
  });

  it('按码取**中文**文案（界面为 zh 时）', () => {
    expect(translateByErrorCode({ errorCode: 'EXECUTOR_NOT_FOUND' })).toBe('执行器不存在');
  });

  it('同一码在**英文**界面下渲染英文文案（本地化的核心断言）', async () => {
    await setLanguage('en');
    expect(translateByErrorCode({ errorCode: 'EXECUTOR_NOT_FOUND' })).toBe('Executor not found');
    // 反向：切回中文必须跟着变（防"只写死了英文"的假修复）
    await setLanguage('zh');
    expect(translateByErrorCode({ errorCode: 'EXECUTOR_NOT_FOUND' })).toBe('执行器不存在');
  });

  it('用 params 插值（占位来自后端 params，不是前端拼串）', () => {
    expect(
      translateByErrorCode({ errorCode: 'TASK_NAME_EXISTS', params: { name: '每日报表' } }),
    ).toBe('任务名「每日报表」已存在');
  });

  // ── F-8（UIAUDIT P3-1）：i18next nesting 注入中和 ─────────────────────────
  //
  // i18next 在插值后对结果串做 nesting 扫描；param 值含 `$t(key)` 时即「数据
  // 牵引词条」注入面（escapeValue:false 全局配置下尤其要防）。translateByErrorCode
  // 在传参前对 params 深中和 `$t(` → `$t (`，下列用例钉住两层：
  //   ① 纯函数：token 被破坏、字符不删除、单次替换即不动点；
  //   ② 集成：恶意 params 经 translateByErrorCode 后，嵌套 key 的词条内容
  //      绝不出现在输出里（只可能是原文回显）。
  it('F-8 纯函数：$t( 被中和为 $t (（不删字符，单次替换即不动点）', () => {
    expect(neutralizeI18nNesting('$t(a.b)')).toBe('$t (a.b)');
    expect(neutralizeI18nNesting('正常参数名')).toBe('正常参数名');
    // 重组用例：中和产物与前后文拼接不得再产生连续 `$t(`
    expect(neutralizeI18nNesting('$t($t(a)')).toBe('$t ($t (a)');
    expect(neutralizeI18nNesting('$$t(a)')).toBe('$$t (a)');
    expect(neutralizeI18nNesting('$t(t(a)')).toBe('$t (t(a)');
    // 中和后不再含可触发的 nesting token
    expect(neutralizeI18nNesting('$t(a.b)')).not.toMatch(/\$t\(/);
  });

  it('F-8 集成：恶意 params {"x":"$t(a.b)"} 不得牵引任意词条进提示', () => {
    // TASK_NAME_EXISTS 词条含 {{name}}——name 注入 `$t(err.EXECUTOR_NOT_FOUND)`
    // 若 nesting 被触发，输出会混入「执行器不存在」（词条内容）。
    const malicious = translateByErrorCode({
      errorCode: 'TASK_NAME_EXISTS',
      params: { name: '$t(err.EXECUTOR_NOT_FOUND)' },
    }) as string;
    expect(malicious).not.toContain('执行器不存在');
    // 字符不删除：原文以中和形态如实可见（可审计、不静默吞内容）
    expect(malicious).toContain('$t (err.EXECUTOR_NOT_FOUND)');
  });

  it('F-8 集成：嵌套在数组里的字符串同样被深中和（数组经 String() 会把内容混进结果串）', () => {
    const malicious = translateByErrorCode({
      errorCode: 'TASK_NAME_EXISTS',
      params: { name: ['$t(err.EXECUTOR_NOT_FOUND)'] },
    }) as string;
    expect(malicious).not.toContain('执行器不存在');
    expect(malicious).toContain('$t (');
  });

  it('未登记的码 → 返回 null（由调用方回落服务端 message），绝不返回裸码', () => {
    // 模拟"后端先上线了新码、前端字典还没跟上"的滚动升级窗口
    const out = translateByErrorCode({ errorCode: 'BRAND_NEW_CODE_FROM_BACKEND' });
    expect(out).toBeNull();
    // 关键：不得把 `err.BRAND_NEW_CODE_FROM_BACKEND` 这种标识符漏给用户
    expect(out ?? '').not.toContain('err.');
  });

  it('无码 → 返回 null（维持既有行为）', () => {
    expect(translateByErrorCode({})).toBeNull();
    expect(translateByErrorCode(null)).toBeNull();
    expect(translateByErrorCode(undefined)).toBeNull();
    // 非字符串码（后端异常形态变化）也不得崩
    expect(translateByErrorCode({ errorCode: 404 })).toBeNull();
  });

  it('getErrMsg：有码走本地化，忽略服务端的中文 message', () => {
    const err = axiosErr({
      errorCode: 'EXECUTOR_NOT_FOUND',
      message: '执行器不存在', // 后端兜底文案（服务端可能已是另一种语言）
    });
    expect(getErrMsg(err)).toBe('执行器不存在');
  });

  it('getErrMsg：未知码回落服务端 message（滚动升级期的降级路径）', async () => {
    await setLanguage('en');
    const err = axiosErr({
      errorCode: 'CODE_THE_FRONTEND_DOES_NOT_KNOW',
      message: '后端兜底文案（中文）',
    });
    // 关键：宁可显示后端的中文兜底，也不显示裸码——后者会被当成"界面坏了"
    expect(getErrMsg(err)).toBe('后端兜底文案（中文）');
  });

  it('getErrMsg：完全没有 errorCode 的老后端 → 行为不变', () => {
    expect(getErrMsg(axiosErr({ message: '某个老接口的错误' }))).toBe('某个老接口的错误');
  });

  it('getErrMsg：非 axios 的普通 Error 与空值仍走原兜底', () => {
    expect(getErrMsg(new Error('boom'))).toBe('boom');
    expect(getErrMsg(null, '自定义兜底')).toBe('自定义兜底');
  });

  it('字典里确实存在 err.* 词条（防止码表与字典脱节）', () => {
    expect(i18n.exists('err.EXECUTOR_NOT_FOUND')).toBe(true);
    expect(i18n.exists('err.TASK_NAME_EXISTS')).toBe(true);
    // 反向守卫：不能对任意字符串都返回 true，否则上面的 exists 断言就是永真
    expect(i18n.exists('err.THIS_CODE_DOES_NOT_EXIST')).toBe(false);
  });
});

/**
 * v2 §2.2 B-3：业务化配额报错。
 *
 * 后端 `err.EMPLOYEE_QUOTA_EXCEEDED` 的词条含 `{{employeeId}}` 与 `{{rule}}` 原值，
 * 直接按码翻译等于把员工 UUID 与英文规则码推给业务用户。这里逐条断言
 * **不含 UUID、不含三条规则原码**，并钉住 zh/en 各自的业务文案。
 */
describe('EMPLOYEE_QUOTA_EXCEEDED 业务化文案（不泄露 UUID / 原码）', () => {
  const UUID = '11111111-1111-4111-8111-111111111111';
  const RULES = ['dailyRuns', 'monthlyRuns', 'maxActive'] as const;
  const ZH_SNIPPET: Record<(typeof RULES)[number], string> = {
    dailyRuns: '今日次数',
    monthlyRuns: '30 天次数',
    maxActive: '同时进行数',
  };
  const EN_SNIPPET: Record<(typeof RULES)[number], string> = {
    dailyRuns: "Today's run limit",
    monthlyRuns: '30-day run limit',
    maxActive: 'concurrent session limit',
  };

  beforeEach(async () => {
    await setLanguage('zh');
  });

  it.each(RULES)('zh：%s → 业务文案，且不含员工 UUID / 英文规则码', (rule) => {
    const text = translateEmployeeQuotaError({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: { employeeId: UUID, rule, layer: 'grant', used: 1, limit: 1, resetsAt: null },
    });
    expect(text).toBeTruthy();
    expect(text).toContain(ZH_SNIPPET[rule]);
    // 显式证明不泄露：UUID 与三条原码一个都不能出现（包括未命中的另两条）。
    expect(text).not.toContain(UUID);
    for (const raw of RULES) expect(text).not.toContain(raw);
    expect(text).not.toContain('EMPLOYEE_QUOTA_EXCEEDED');
  });

  it.each(RULES)('en：%s → 英文业务文案，且不含员工 UUID / 英文规则码', async (rule) => {
    await setLanguage('en');
    const text = translateEmployeeQuotaError({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: { employeeId: UUID, rule, used: 1, limit: 1 },
    });
    expect(text).toBeTruthy();
    expect(text).toContain(EN_SNIPPET[rule]);
    expect(text).not.toContain(UUID);
    for (const raw of RULES) expect(text).not.toContain(raw);
  });

  it('未知 / 缺失 rule → 通用业务文案，仍不泄露 UUID 或原码', () => {
    const unknown = translateEmployeeQuotaError({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: { employeeId: UUID, rule: 'someInternalRule' },
    });
    const missing = translateEmployeeQuotaError({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: { employeeId: UUID },
    });
    expect(unknown).toBeTruthy();
    expect(missing).toBe(unknown);
    expect(unknown).toContain('操作次数已达上限');
    expect(unknown).not.toContain(UUID);
    expect(unknown).not.toContain('someInternalRule');
    for (const raw of RULES) expect(unknown).not.toContain(raw);
  });

  it('全局 toast 出口（translateByErrorCode / getErrMsg）同样不泄露 UUID 或原码', () => {
    const viaCode = translateByErrorCode({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: { employeeId: UUID, rule: 'dailyRuns' },
    });
    expect(viaCode).toContain('今日次数已用完');
    expect(viaCode).not.toContain(UUID);
    for (const raw of RULES) expect(viaCode).not.toContain(raw);

    const viaErr = getErrMsg(
      axiosErr({
        errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
        params: { employeeId: UUID, rule: 'monthlyRuns' },
        message: `员工 ${UUID} 的配额已用尽（dailyRuns：1/1）`,
      }),
    );
    expect(viaErr).toContain('30 天次数已用完');
    expect(viaErr).not.toContain(UUID);
    for (const raw of RULES) expect(viaErr).not.toContain(raw);
  });

  it('其它错误码仍走 translateByErrorCode 既有口径', () => {
    expect(translateEmployeeQuotaError({ errorCode: 'EXECUTOR_NOT_FOUND' })).toBe('执行器不存在');
    expect(
      translateEmployeeQuotaError({ errorCode: 'TASK_NAME_EXISTS', params: { name: '报表' } }),
    ).toBe('任务名「报表」已存在');
    // 未知码依旧返回 null（由调用方回落服务端 message），不冒出裸码。
    expect(translateEmployeeQuotaError({ errorCode: 'BRAND_NEW_CODE_FROM_BACKEND' })).toBeNull();
  });

  it('空入参返回 null，不抛异常', () => {
    expect(translateEmployeeQuotaError(null)).toBeNull();
    expect(translateEmployeeQuotaError(undefined)).toBeNull();
    expect(translateEmployeeQuotaError({})).toBeNull();
  });
});
