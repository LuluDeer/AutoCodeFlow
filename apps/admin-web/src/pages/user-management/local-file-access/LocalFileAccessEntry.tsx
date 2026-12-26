/**
 * W43-H：本地文件访问授权行内入口（按钮 + 受控抽屉，状态自持）。
 *
 * 页面只接线一个组件，避免用户管理页继续撞行数棘轮；抽屉本体见
 * LocalFileAccessDrawer。
 */
import { useState } from 'react';
import { Button } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { User } from '../../../api/users';
import LocalFileAccessDrawer from './LocalFileAccessDrawer';

export default function LocalFileAccessEntry({ user }: { user: User }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="link"
        size="small"
        icon={<FolderOpenOutlined />}
        style={{ paddingInline: 0 }}
        onClick={() => setOpen(true)}
      >
        {t('users.localFileAccess.trigger')}
      </Button>
      <LocalFileAccessDrawer
        user={open ? user : null}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
