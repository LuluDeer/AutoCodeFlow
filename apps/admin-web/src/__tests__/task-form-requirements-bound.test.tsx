/**
 * 多值字段边界守卫（owner-multiselect）：requirements 前端限选 ↔ 后端数组上限。
 *
 * 背景：8 处 `mode="multiple"` Select 的选项集都受后端上限约束或与后端无冲突，
 * 同族的 `requirements` 控件却是 `mode="tags"`——用户可手敲任意多条，没有选项数
 * 天然上限。后端 `CreateTaskDto.requirements` 有 `@ArrayMaxSize(50)`，前端此前
 * 无 `maxCount`，第 51 条一路透传吃裸 400（与 alert channels≤6 同类口径漂移）。
 *
 * 反证策略（与 secret-key-policy-source-guard 同范式）：前后端不在同一依赖图，
 * 直接读两侧源码比对字面量——任一侧漂移（后端上限改了 / 前端 maxCount 被删）
 * 立即变红；另加一条 antd 行为断言，证明 maxCount 在本仓库的 antd 版本下确实
 * 挡得住第 N+1 个 tag。
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, fireEvent } from '@testing-library/react';
import { Form, Select } from 'antd';
import { TASK_REQUIREMENTS_MAX_COUNT } from '../components/task-form/TaskFormBasicSection';

const FRONTEND_SOURCE = join(
  __dirname,
  '../components/task-form/TaskFormBasicSection.tsx',
);
/** admin-web/src/__tests__ → admin-api/src（仓库内相对路径） */
const BACKEND_DTO = join(
  __dirname,
  '../../../admin-api/src/modules/task/dto/create-task.dto.ts',
);

/** 从后端 DTO 抽出紧贴 requirements 字段声明上方的 @ArrayMaxSize(n)。 */
function backendRequirementsMax(source: string): number | null {
  const field = source.indexOf('requirements?: string[]');
  if (field < 0) return null;
  const before = source.slice(0, field);
  const matches = Array.from(before.matchAll(/@ArrayMaxSize\((\d+)\)/g));
  const nearest = matches[matches.length - 1];
  return nearest ? Number(nearest[1]) : null;
}

describe('requirements 多值字段：前端限选与后端 @ArrayMaxSize 对齐', () => {
  const frontend = readFileSync(FRONTEND_SOURCE, 'utf-8');
  const backend = readFileSync(BACKEND_DTO, 'utf-8');

  it('守卫自证：两侧源码都在预期位置且字段可定位（反永真）', () => {
    expect(frontend).toContain('name="requirements"');
    expect(backend).toContain('requirements?: string[]');
    expect(backendRequirementsMax(backend)).not.toBeNull();
  });

  it('前端上限常量 == 后端 @ArrayMaxSize（当前 50），漂移即红', () => {
    expect(TASK_REQUIREMENTS_MAX_COUNT).toBe(50);
    expect(backendRequirementsMax(backend)).toBe(TASK_REQUIREMENTS_MAX_COUNT);
  });

  it('requirements 的 Select 真的挂了 maxCount（删除守卫即红）', () => {
    const item = frontend.slice(frontend.indexOf('name="requirements"'));
    const block = item.slice(0, item.indexOf('</Form.Item>'));
    expect(block).toContain('mode="tags"');
    expect(block).toContain('maxCount={TASK_REQUIREMENTS_MAX_COUNT}');
  });

  it('antd 行为反证：mode=tags + maxCount=N 时第 N+1 个 tag 进不来', () => {
    const N = 3; // 用小 N 证明机制；真实上限由上面常量守卫钉在 50
    const seen: string[][] = [];
    const { container } = render(
      <Form initialValues={{ requirements: [] }}>
        <Form.Item name="requirements">
          <Select
            mode="tags"
            open={false}
            maxCount={N}
            onChange={(v: string[]) => seen.push(v)}
          />
        </Form.Item>
      </Form>,
    );
    const input = container.querySelector<HTMLInputElement>('.ant-select input')!;
    expect(input).toBeTruthy();

    for (let i = 1; i <= N + 1; i++) {
      fireEvent.change(input, { target: { value: `dep-${i}` } });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
    }

    const chips = Array.from(
      container.querySelectorAll('.ant-select-selection-item-content'),
    ).map((el) => el.textContent);
    expect(chips).toHaveLength(N);
    expect(chips).toEqual(['dep-1', 'dep-2', 'dep-3']);
    // 最后一次 onChange（若被触发）也绝不能带第 4 项
    for (const value of seen) expect(value.length).toBeLessThanOrEqual(N);
  });
});
