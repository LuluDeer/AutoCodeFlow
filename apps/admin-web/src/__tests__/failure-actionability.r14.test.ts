/**
 * Round 14 · task-55（C）：写动作失败的提示不可操作。
 *
 * ## 缺陷（R13 审计列出但未修）
 *
 * `execPkg.pushFail` = 「推送失败」、`batchAction.rotateFail` = 「批量 Token 轮换失败」：
 * 用户知道失败了，但**不知道下一步做什么** —— 等一会儿再点一次？还是去补一台在线
 * 执行器 / 检查 `ADMIN_API_URL` / 确认账号权限？两句文案在两种完全不同的处置之间
 * 没有区分。
 *
 * ## 真实失败形态（读代码确认，不是猜）
 *
 * · `POST /executor-packages/:id/push` 的抛出侧只有三种（`pushToExecutors`）：
 *   `EXECUTOR_PACKAGE_PUSH_NO_TARGETS`（**503**，没有在线目标 ⇒ 执行器下次心跳
 *   即恢复，暂时性）、`_URL_NOT_CONFIGURED` / `_URL_INVALID`（**503**，配置缺失或
 *   非法 ⇒ 确定性，重试无用）。逐台失败**不进异常**，走 `results[].error`。
 * · `POST /executors/:id/rotate-token`：`EXECUTOR_NOT_FOUND`（404）、非 ADMIN 的
 *   403、bcrypt/DB 的 500 —— 全是确定性失败；网络层失败与 502/503/504 才是暂时性。
 *
 * 两处都是 POST，`api/client.ts` 的传输层重试只覆盖安全方法 ⇒ 不会自动重放，
 * 提示必须自己说清「再点有没有用」。
 *
 * ## 判据
 *
 * 与 `api/client.ts:486` 的瞬时可重试集**逐字同口径**：无响应 / 502 / 503 / 504
 * ⇒ 可重试；其余（4xx 与 500）⇒ 需先处理根因。沿用 R7 桌面端 `controlNoticeKey`
 * 的形态（纯函数返回**词条键**，文案留在 i18n），不自创第三套文案。
 *
 * 反证：把 `actionableFailureKey` 改成恒返回 `retryable` 键 ⇒ 「4xx/500 应说
 * 重试无效」那组红；把两处调用点改回裸文案 ⇒ 渲染/文案用例红。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRetryableFailure, failureActionHint, withFailureAction } from '../utils/failure-action';
import { zh as ZH, en as EN } from '../locales/merged';

const SRC = join(__dirname, '..');
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');


describe('Round14-C 判据：可重试 vs 需先处理根因（与 client.ts 瞬时集同口径）', () => {
  it('网络层失败（无 response）⇒ 可重试', () => {
    // axios 的 ERR_NETWORK：message 是 "Network Error"，没有 response。
    expect(isRetryableFailure(new Error('Network Error'))).toBe(true);
    expect(failureActionHint(new Error('Network Error'))).toBe(ZH['http.error.retryable']);
  });

  it('502 / 503 / 504 ⇒ 可重试（与 client.ts 的 isTransient 逐字同集）', () => {
    for (const status of [502, 503, 504]) {
      expect(isRetryableFailure({ __status: status }), `${status} 应可重试`).toBe(true);
      // 拦截器剥掉 .response 后挂 __status；原始 axios error 走 response.status。
      expect(isRetryableFailure({ response: { status } }), `${status} 双路径都要认`).toBe(true);
    }
  });

  it('4xx 与 500 ⇒ 需先处理根因（重试只会把同一次失败再打一遍）', () => {
    for (const status of [400, 403, 404, 409, 429, 500]) {
      expect(isRetryableFailure({ __status: status }), `${status} 不应说可重试`).toBe(false);
      expect(failureActionHint({ __status: status }), `${status} 应说重试无效`).toBe(ZH['http.error.needsFix']);
    }
  });

  it('推送接口的真实失败码（全部 503）⇒ 提示可重试', () => {
    // 后端 catalog：EXECUTOR_PACKAGE_PUSH_NO_TARGETS / _URL_NOT_CONFIGURED /
    // _URL_INVALID 三条都是 503（见 common/errors/catalog/executor.ts）。
    expect(failureActionHint({ errorCode: 'EXECUTOR_PACKAGE_PUSH_NO_TARGETS', __status: 503 }))
      .toBe(ZH['http.error.retryable']);
  });

  it('轮换接口的真实失败码（404 / 403 / 500）⇒ 提示需先处理根因', () => {
    expect(failureActionHint({ errorCode: 'EXECUTOR_NOT_FOUND', __status: 404 }))
      .toBe(ZH['http.error.needsFix']);
    expect(failureActionHint({ message: '没有操作权限', __status: 403 }))
      .toBe(ZH['http.error.needsFix']);
    expect(failureActionHint({ message: 'Internal server error', __status: 500 }))
      .toBe(ZH['http.error.needsFix']);
  });

  it('withFailureAction 拼成「原因 — 下一步」，两态后缀不同', () => {
    expect(withFailureAction({ __status: 503 }, '推送失败')).toBe(`推送失败 — ${ZH['http.error.retryable']}`);
    expect(withFailureAction({ __status: 403 }, '推送失败')).toBe(`推送失败 — ${ZH['http.error.needsFix']}`);
  });

  it('畸形输入不崩（null / 字符串 / 数字 / 数组）', () => {
    for (const bad of [null, undefined, 'boom', 42, [], { __status: 'x' }, { response: {} }]) {
      expect(() => isRetryableFailure(bad)).not.toThrow();
    }
    // 无可用状态码 ⇒ 保守判「可重试」（只影响一句后缀，不改变控制流）。
    expect(isRetryableFailure(null)).toBe(true);
    expect(isRetryableFailure({ __status: 'x' })).toBe(true);
  });
});

describe('Round14-C 词条：zh/en 双键存在且同形（不自创第三套文案）', () => {
  it('两条新键在 zh / en 两套真实字典里都存在', () => {
    for (const key of ['http.error.retryable', 'http.error.needsFix']) {
      expect(ZH, `${key} 在 zh 缺失`).toHaveProperty(key);
      expect(EN, `${key} 在 en 缺失`).toHaveProperty(key);
    }
  });

  it('与既有 http.error.* 同族：都是「短判断 + 下一步」，不是裸「失败」', () => {
    // 裸「失败」= 没有下一步。两条新文案都必须比「失败」长且含动作词。
    expect(ZH['http.error.retryable']).toContain('重试');
    expect(ZH['http.error.needsFix']).toContain('处理');
    expect(EN['http.error.retryable'].toLowerCase()).toContain('try again');
    expect(EN['http.error.needsFix'].toLowerCase()).toContain('resolve');
  });
});

describe('Round14-C 接线：两处调用点真的用了判据（不是只加了工具函数）', () => {
  it('ExecutorPackagesPage 推送兜底带可操作后缀', () => {
    const src = stripComments(readFileSync(join(SRC, 'pages/ExecutorPackagesPage.tsx'), 'utf-8'));
    expect(src).toContain('withFailureAction');
    // 反证锚：裸 getErrMsg(e, t('execPkg.pushFail')) 单串形态不得回潮。
    expect(src).not.toContain("getErrMsg(e, t('execPkg.pushFail')) }]");
  });

  it('batchActions 轮换兜底带可操作后缀（逐台 + 汇总两条路径）', () => {
    const src = stripComments(readFileSync(join(SRC, 'components/executor/batchActions.tsx'), 'utf-8'));
    // 逐台兜底走 fallbackFor（runBatch 第 4 参），且**该实参本身**必须求值
    // withFailureAction —— 只断言「文件里出现过这个标识符」挡不住「把 rotate
    // 那一处换回静态串、别处还留着」的回退（实测：那种改法能全绿）。
    expect(src).toMatch(/\(err\)\s*=>\s*withFailureAction\(err,\s*t\('batchAction\.operateFail'\)\)/);
    // 汇总/回调自身抛错那条路径同样要带后缀。
    expect(src).toMatch(/showApiError\(err,\s*withFailureAction\(err,\s*t\('batchAction\.rotateFail'\)\)\)/);
  });

  it('runBatch 不传 fallbackFor 时行为逐位不变（向后兼容）', () => {
    const src = stripComments(readFileSync(join(SRC, 'components/executor/batchActions.tsx'), 'utf-8'));
    expect(src).toContain('fallbackFor ? fallbackFor(r.reason) : fallbackMsg');
  });
});
