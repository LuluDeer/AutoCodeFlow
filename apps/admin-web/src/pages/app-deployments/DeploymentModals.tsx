import { Modal, Select, Alert, Form, Input, Typography, theme } from 'antd';
import type { FormInstance } from 'antd';
import { RocketOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import DeployModeFields from '../../components/DeployModeFields';
import ExecutorCard from '../../components/executor/DeployExecutorOption';
import type { ExecutorPickerItem, BindableExecutor } from '../../api/executors';

const { Text } = Typography;

export interface DeployDeploymentModalProps {
  open: boolean;
  applyMode: boolean;
  applyDone: boolean;
  confirmLoading: boolean;
  form: FormInstance;
  selectableExecutors: ExecutorPickerItem[];
  availableExecutors: ExecutorPickerItem[];
  pickerTruncated: { total: number; limit: number } | null;
  onCancel: () => void;
  onOk: () => void;
}

export function DeployDeploymentModal({
  open, applyMode, applyDone, confirmLoading, form,
  selectableExecutors, availableExecutors, pickerTruncated,
  onCancel, onOk,
}: DeployDeploymentModalProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  return (
      <Modal
        title={applyMode ? t('appDeploy.modal.applyTitle') : t('appDeploy.modal.create')}
        open={open}
        onCancel={onCancel}
        onOk={onOk}
        confirmLoading={confirmLoading}
        okText={applyMode ? t('appDeploy.action.submitApply') : t('appDeploy.action.deployNow')}
        okButtonProps={{ icon: <RocketOutlined /> }}
        width={540}
      >
        <Alert
          type="info"
          icon={<ThunderboltOutlined />}
          showIcon
          title={applyMode ? t('appDeploy.alert.applyIntro') : t('appDeploy.modal.smartScheduling')}
          style={{ marginBottom: 16 }}
        />
        {applyMode && (
          <Alert
            type="warning"
            showIcon
            title={t('executor.ownerPicker.applyModeNotice')}
            style={{ marginBottom: 16 }}
          />
        )}
        {applyDone && (
          <Alert type="success" showIcon title={t('appDeploy.msg.applyPendingOwner')} style={{ marginBottom: 16 }} />
        )}

        <Form form={form} layout="vertical">
          {/* P1-15：runMode 字段 + 模式说明抽到共享组件 DeployModeFields，
              与列表页快速部署复用同一份说明文案。 */}
          <DeployModeFields buttonStyle="solid" />
          <Form.Item
            name="executorId"
            label={t('appDeploy.field.selectExecutor')}
          >
            {/* antd 6.6：Select 的 dropdownRender 已废弃 → popupRender
                （签名同为 (menu) => ReactNode，行为不变） */}
            <Select
              placeholder={t('appDeploy.placeholder.autoExecutor')}
              allowClear
              showSearch
              /* 执行器随接入增长，纯下拉无法高效定位。选项 label 是
                 ExecutorCard（ReactNode），默认按 value 过滤匹配不到；
                 挂可搜索字符串字段（名称 + 地址，大小写不敏感）自写过滤。 */
              filterOption={(input, option) =>
                String(option?.searchText ?? '').toLowerCase().includes(input.toLowerCase())
              }
              popupRender={(menu) => (
                <>
                  {selectableExecutors.length > 0 && (
                    <div style={{ padding: '8px 12px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>{t('appDeploy.executor.availableHeader', { count: selectableExecutors.length })}</Text>
                    </div>
                  )}
                  {/* picker 超限的显式告警（复用执行器列表页的截断文案）：
                      搜索/候选只覆盖前 limit 台，必须让用户知道总数不止这些，
                      不许静默截断。 */}
                  {pickerTruncated && (
                    <div style={{ padding: '8px 12px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                      <Text type="warning" style={{ fontSize: 12 }}>
                        {t('execList.truncated', { total: pickerTruncated.total, limit: pickerTruncated.limit })}
                      </Text>
                    </div>
                  )}
                  {menu}
                </>
              )}
            >
              {selectableExecutors.map(e => (
                <Select.Option key={e.id} value={e.id} searchText={`${e.appName} ${e.address}`}>
                  <ExecutorCard executor={e} />
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          {applyMode && (
            <Form.Item
              name="executorIdManual"
              label={t('appDeploy.field.applyExecutorId')}
              extra={t('appDeploy.field.applyExecutorIdHint')}
            >
              <Input placeholder={t('appDeploy.placeholder.applyExecutorId')} allowClear />
            </Form.Item>
          )}
        </Form>

        {availableExecutors.length > 0 && (
          <div style={{ background: token.colorFillQuaternary, borderRadius: 8, padding: 12}}>
            <Text type="secondary" style={{ fontSize: 12}}>{t('appDeploy.executor.overview')}</Text>
            {availableExecutors.slice(0, 4).map(e => (
              <ExecutorCard key={e.id} executor={e} />
            ))}
            {availableExecutors.length > 4 && (
              <Text type="secondary" style={{ fontSize: 12 }}>{t('appDeploy.executor.more', { count: availableExecutors.length - 4 })}</Text>
            )}
          </div>
        )}
      </Modal>
  );
}

export interface BindExecutorModalProps {
  open: boolean;
  confirmLoading: boolean;
  bindTargetId: string | undefined;
  bindableExecutors: BindableExecutor[];
  bindReason: string;
  hasPendingBinding: boolean;
  onCancel: () => void;
  onOk: () => void;
  onTargetChange: (v: string) => void;
  onReasonChange: (v: string) => void;
}

export function BindExecutorModal({
  open, confirmLoading, bindTargetId, bindableExecutors, bindReason, hasPendingBinding,
  onCancel, onOk, onTargetChange, onReasonChange,
}: BindExecutorModalProps) {
  const { t } = useTranslation();
  return (
      <Modal
        title={t('executor.ownerPicker.applyBindingTitle')}
        open={open}
        onCancel={onCancel}
        onOk={onOk}
        confirmLoading={confirmLoading}
        okText={t('executor.ownerPicker.submit')}
        okButtonProps={{
          disabled:
            !bindTargetId ||
            !!bindableExecutors.find((e) => e.id === bindTargetId)?.pending,
        }}
        width={480}
      >
        <Alert
          type="info"
          showIcon
          title={t('executor.ownerPicker.applyBindingDesc')}
          style={{ marginBottom: 16 }}
        />
        {hasPendingBinding && (
          <Alert
            type="success"
            showIcon
            title={t('executor.ownerPicker.submitted')}
            style={{ marginBottom: 16 }}
          />
        )}
        <Form layout="vertical">
          <Form.Item label={t('executor.ownerPicker.selectDevice')} required>
            <Select
              showSearch
              placeholder={t('executor.ownerPicker.selectDevicePlaceholder')}
              value={bindTargetId}
              onChange={(v) => onTargetChange(v)}
              filterOption={(input, option) =>
                String(option?.searchText ?? '').toLowerCase().includes(input.toLowerCase())
              }
            >
              {bindableExecutors.map((e) => (
                <Select.Option key={e.id} value={e.id} searchText={`${e.appName} ${e.address}`}>
                  {e.appName} ({e.address}){e.pending ? ` · ${t('executor.ownerPicker.pendingTag')}` : ''}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label={t('executor.ownerPicker.reason')}>
            <Input.TextArea
              rows={3}
              maxLength={500}
              value={bindReason}
              onChange={(e) => onReasonChange(e.target.value)}
              placeholder={t('executor.ownerPicker.reasonPlaceholder')}
            />
          </Form.Item>
        </Form>
        {bindableExecutors.length === 0 && (
          <Text type="secondary">{t('executor.ownerPicker.noBindable')}</Text>
        )}
      </Modal>
  );
}
