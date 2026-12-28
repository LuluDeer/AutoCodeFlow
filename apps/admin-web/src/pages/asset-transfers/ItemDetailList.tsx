import { useTranslation } from 'react-i18next';
import { Typography } from 'antd';
import type { AssetTransferItem } from '../../api/assetTransfers';

const { Text } = Typography;

/**
 * W4-4：移交单资产明细（类别 · 数量 · 样例标题前 5 个）。
 * 页面表格与发起弹窗预览共用。
 */
export default function ItemDetailList({ items }: { items: AssetTransferItem[] }) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return <Text type="secondary">{t('assetTransfers.preview.empty')}</Text>;
  }
  return (
    <ul style={{ paddingInlineStart: 20, marginTop: 0 }}>
      {items.map((item) => {
        const key = `assetTransfers.item.kind.${item.kind}`;
        const kindLabel = t(key) === key ? item.kind : t(key);
        const sep = t('common.listSep.comma');
        return (
          <li key={item.kind}>
            {kindLabel} · {t('assetTransfers.column.count')} {item.count}
            {item.labels.length > 0
              ? `（${item.labels.slice(0, 5).join(sep)}）`
              : ''}
          </li>
        );
      })}
    </ul>
  );
}
