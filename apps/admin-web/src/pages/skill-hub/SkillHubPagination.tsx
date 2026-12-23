/**
 * R40-S7：技能大厅分页条（三 Tab 共用，紧凑右对齐）。
 */
import { Pagination } from 'antd';

interface SkillHubPaginationProps {
  current: number;
  pageSize: number;
  total: number;
  onChange: (page: number, pageSize: number) => void;
}

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export function SkillHubPagination({
  current,
  pageSize,
  total,
  onChange,
}: SkillHubPaginationProps) {
  return (
    <Pagination
      style={{ marginTop: 16, justifyContent: 'flex-end' }}
      current={current}
      pageSize={pageSize}
      total={total}
      showSizeChanger
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      onChange={onChange}
    />
  );
}
