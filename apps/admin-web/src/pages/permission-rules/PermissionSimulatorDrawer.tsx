// ALLOW: Wave 44–58 功能与测试集中本文件（PermissionSimulatorDrawer@L202 函数体 499 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Live Permission Rules Simulator Drawer ("模拟测试 / Test Tool Call").
 *
 * Calls read-only `POST /permission-rules/test` and renders the final verdict
 * badge, matched winning rule summary, and step-by-step evaluation trace across
 * all rules.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExperimentOutlined,
  InfoCircleOutlined,
  MinusCircleOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';

import { testPermissionRules } from '../../api/permissionRules';
import { useIsMobile } from '../../hooks/useIsMobile';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import type {
  BiFn,
  PermissionRuleEffect,
  PermissionRuleTraceEntry,
  PermissionTestVerdict,
  TestPermissionRuleRequest,
  TestPermissionRuleResponse,
} from './types';

const { Text } = Typography;

interface SimulatorPreset {
  key: string;
  zh: string;
  en: string;
  values: TestPermissionRuleRequest;
}

const SIMULATOR_PRESETS: readonly SimulatorPreset[] = [
  {
    key: 'git-status',
    zh: '只读 Git (git status)',
    en: 'Read-only Git (git status)',
    values: {
      toolName: 'execute_command',
      command: 'git status --short',
      filePath: '',
      targetHost: '',
    },
  },
  {
    key: 'prod-db-write',
    zh: '生产库写入 (UPDATE)',
    en: 'Prod DB Write (UPDATE)',
    values: {
      toolName: 'execute_sql',
      command: 'UPDATE invoices SET status = "paid" WHERE id = 42',
      targetHost: 'db-prod-01.internal',
      filePath: '',
    },
  },
  {
    key: 'destructive-shell',
    zh: '破坏性 Shell (rm -rf /)',
    en: 'Destructive Shell (rm -rf /)',
    values: {
      toolName: 'execute_command',
      command: 'rm -rf /var/data',
      filePath: '',
      targetHost: '',
    },
  },
  {
    key: 'metadata-ssrf',
    zh: '元数据 SSRF (169.254.169.254)',
    en: 'Metadata SSRF (169.254.169.254)',
    values: {
      toolName: 'http_request',
      targetHost: '169.254.169.254',
      command: '',
      filePath: '',
    },
  },
];

export interface PermissionSimulatorDrawerProps {
  open: boolean;
  initialValues?: Partial<TestPermissionRuleRequest> | null;
  onClose: () => void;
  bi: BiFn;
}

function effectTagColor(effect: PermissionRuleEffect): string {
  if (effect === 'allow') return 'success';
  if (effect === 'ask') return 'warning';
  return 'error';
}

function effectLabel(effect: PermissionRuleEffect, bi: BiFn): string {
  if (effect === 'allow') return bi('允许 (ALLOW)', 'ALLOW');
  if (effect === 'ask') return bi('审批 (ASK)', 'ASK');
  return bi('拒绝 (DENY)', 'DENY');
}

function verdictMeta(
  verdict: PermissionTestVerdict,
  bi: BiFn,
): { icon: ReactNode; title: string; tagColor: string; subtitle: string } {
  if (verdict === 'allow') {
    return {
      icon: <CheckCircleOutlined style={{ fontSize: 20 }} />,
      title: 'ALLOW',
      tagColor: 'success',
      subtitle: bi(
        '命中的最高优先级规则放行该工具调用，无需人工干预。',
        'Top matching rule allows this tool call automatically.',
      ),
    };
  }
  if (verdict === 'ask') {
    return {
      icon: <QuestionCircleOutlined style={{ fontSize: 20 }} />,
      title: 'ASK',
      tagColor: 'warning',
      subtitle: bi(
        '命中的规则要求在执行前发起人工审批确认。',
        'Matched rule requires operator approval before execution.',
      ),
    };
  }
  if (verdict === 'deny') {
    return {
      icon: <StopOutlined style={{ fontSize: 20 }} />,
      title: 'DENY',
      tagColor: 'error',
      subtitle: bi(
        '命中的规则硬拒绝该工具调用，运行时将直接拦截。',
        'Matched rule hard-denies this tool call at runtime.',
      ),
    };
  }
  return {
    icon: <InfoCircleOutlined style={{ fontSize: 20 }} />,
    title: 'DEFAULT_FALLBACK',
    tagColor: 'processing',
    subtitle: bi(
      '无任何启用规则命中，将回落到平台默认工具权限基线策略。',
      'No enabled rule matched; runtime falls back to the platform default policy.',
    ),
  };
}

function traceStepIcon(entry: PermissionRuleTraceEntry): ReactNode {
  if (!entry.matched) {
    return (
      <MinusCircleOutlined
        style={{ fontSize: 16, color: 'var(--acf-color-text-tertiary)' }}
      />
    );
  }
  if (entry.effect === 'allow') {
    return (
      <CheckCircleOutlined
        style={{ fontSize: 16, color: 'var(--acf-color-success)' }}
      />
    );
  }
  if (entry.effect === 'ask') {
    return (
      <QuestionCircleOutlined
        style={{ fontSize: 16, color: 'var(--acf-color-warning)' }}
      />
    );
  }
  return (
    <CloseCircleOutlined
      style={{ fontSize: 16, color: 'var(--acf-color-danger)' }}
    />
  );
}

export default function PermissionSimulatorDrawer({
  open,
  initialValues,
  onClose,
  bi,
}: PermissionSimulatorDrawerProps) {
  const isMobile = useIsMobile();

  const [toolName, setToolName] = useState('execute_command');
  const [command, setCommand] = useState('');
  const [filePath, setFilePath] = useState('');
  const [targetHost, setTargetHost] = useState('');
  const [projectId, setProjectId] = useState('');
  const [employeeId, setEmployeeId] = useState('');

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestPermissionRuleResponse | null>(null);
  const [testedAt, setTestedAt] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open || !initialValues) return;
    setToolName(initialValues.toolName ?? '');
    setCommand(initialValues.command ?? '');
    setFilePath(initialValues.filePath ?? '');
    setTargetHost(initialValues.targetHost ?? '');
    setProjectId(initialValues.projectId ?? '');
    setEmployeeId(initialValues.employeeId ?? '');
    setValidationError(null);
    setResult(null);
  }, [open, initialValues]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleReset = () => {
    abortRef.current?.abort();
    setToolName('');
    setCommand('');
    setFilePath('');
    setTargetHost('');
    setProjectId('');
    setEmployeeId('');
    setValidationError(null);
    setResult(null);
    setTestedAt(null);
  };

  const executeTest = async (payload: TestPermissionRuleRequest) => {
    const trimmedTool = payload.toolName.trim();
    if (!trimmedTool) {
      setValidationError(
        bi('请输入待测工具名称 (toolName)', 'Please enter a toolName to test'),
      );
      return;
    }
    setValidationError(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    try {
      const requestBody: TestPermissionRuleRequest = {
        toolName: trimmedTool,
        ...(payload.command?.trim() ? { command: payload.command.trim() } : {}),
        ...(payload.filePath?.trim()
          ? { filePath: payload.filePath.trim() }
          : {}),
        ...(payload.targetHost?.trim()
          ? { targetHost: payload.targetHost.trim() }
          : {}),
        ...(payload.projectId?.trim()
          ? { projectId: payload.projectId.trim() }
          : {}),
        ...(payload.employeeId?.trim()
          ? { employeeId: payload.employeeId.trim() }
          : {}),
      };
      const res = await testPermissionRules(requestBody, controller.signal);
      if (controller.signal.aborted) return;
      setResult(res);
      setTestedAt(res.evaluatedAt ?? new Date().toISOString());
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      showApiError(
        err,
        bi('权限规则模拟测试失败', 'Permission rule simulation failed'),
      );
    } finally {
      if (!controller.signal.aborted) {
        setRunning(false);
      }
    }
  };

  const handleRunTest = () => {
    void executeTest({
      toolName,
      command,
      filePath,
      targetHost,
      projectId,
      employeeId,
    });
  };

  const handleApplyPreset = (preset: SimulatorPreset) => {
    setToolName(preset.values.toolName);
    setCommand(preset.values.command ?? '');
    setFilePath(preset.values.filePath ?? '');
    setTargetHost(preset.values.targetHost ?? '');
    setValidationError(null);
    void executeTest({
      ...preset.values,
      projectId: projectId.trim() || undefined,
      employeeId: employeeId.trim() || undefined,
    });
  };

  const meta = result ? verdictMeta(result.verdict, bi) : null;
  const traceItems = result?.trace ?? [];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 680}
      destroyOnHidden={false}
      title={
        <Space size={8}>
          <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{bi('模拟测试 · Test Tool Call', 'Test Tool Call Simulator')}</span>
        </Space>
      }
      extra={
        <Space size={6}>
          <Button size="small" icon={<ReloadOutlined />} onClick={handleReset}>
            {bi('清空', 'Reset')}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<ExperimentOutlined />}
            loading={running}
            onClick={handleRunTest}
            data-testid="pr-sim-run-btn"
          >
            {bi('运行模拟', 'Run Test')}
          </Button>
        </Space>
      }
      styles={{
        body: {
          paddingTop: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        },
      }}
    >
      <Alert
        type="info"
        showIcon
        title={bi(
          '零副作用干跑评估：按规则优先级逐条验证 Glob 匹配，返回最终裁决及完整求值轨迹。',
          'Read-only dry run: evaluates active rules by priority and shows the final verdict with step-by-step trace.',
        )}
      />

      <div className="pr-sim-panel" data-testid="pr-sim-form">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Text strong style={{ fontSize: 13 }}>
            {bi('工具调用输入参数', 'Tool Call Inputs')}
          </Text>
          <Space size={6} wrap>
            {SIMULATOR_PRESETS.map((preset) => (
              <Button
                key={preset.key}
                size="small"
                data-testid={`pr-sim-preset-${preset.key}`}
                onClick={() => handleApplyPreset(preset)}
              >
                {bi(preset.zh, preset.en)}
              </Button>
            ))}
          </Space>
        </div>

        {validationError && (
          <Alert type="warning" showIcon title={validationError} />
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
            gap: 10,
          }}
        >
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('工具名 (toolName) *', 'Tool Name (toolName) *')}
            </Text>
            <Input
              className="pr-mono"
              value={toolName}
              onChange={(e) => {
                setToolName(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="e.g. execute_command / write_file"
              data-testid="pr-sim-tool-input"
            />
          </div>
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('目标主机 (targetHost)', 'Target Host (targetHost)')}
            </Text>
            <Input
              className="pr-mono"
              value={targetHost}
              onChange={(e) => setTargetHost(e.target.value)}
              placeholder="e.g. db-prod-01.internal / 169.254.169.254"
              data-testid="pr-sim-host-input"
            />
          </div>
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('命令字符串 (command)', 'Command (command)')}
            </Text>
            <Input
              className="pr-mono"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="e.g. git status / rm -rf /"
              data-testid="pr-sim-command-input"
            />
          </div>
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('文件路径 (filePath)', 'File Path (filePath)')}
            </Text>
            <Input
              className="pr-mono"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="e.g. /workspace/app.ts or /etc/passwd"
              data-testid="pr-sim-filepath-input"
            />
          </div>
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('项目 ID (projectId)', 'Project ID (projectId)')}
            </Text>
            <Input
              className="pr-mono"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              placeholder={bi('可选项目 UUID', 'Optional Project UUID')}
              data-testid="pr-sim-project-input"
            />
          </div>
          <div>
            <Text
              type="secondary"
              style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
            >
              {bi('数字员工 ID (employeeId)', 'Employee ID (employeeId)')}
            </Text>
            <Input
              className="pr-mono"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              placeholder={bi('可选员工 UUID', 'Optional Employee UUID')}
              data-testid="pr-sim-employee-input"
            />
          </div>
        </div>
      </div>

      {running ? (
        <div
          style={{
            textAlign: 'center',
            padding: '28px 0',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Spin />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi('正在按优先级顺序逐条评估权限规则…', 'Evaluating permission rules in priority order…')}
          </Text>
        </div>
      ) : result && meta ? (
        <>
          <div
            className={`pr-verdict-banner pr-verdict-${result.verdict}`}
            data-testid="pr-sim-verdict-banner"
          >
            <div className="pr-verdict-head">
              <Space size={8} align="center">
                {meta.icon}
                <Text
                  strong
                  className="pr-mono"
                  style={{ fontSize: 16, color: 'inherit' }}
                  data-testid="pr-sim-verdict-value"
                >
                  {meta.title}
                </Text>
                <Tag color={meta.tagColor} style={{ margin: 0, fontWeight: 600 }}>
                  {result.nonOverridableBlocked
                    ? bi('系统不可覆盖破坏性命令硬防线', 'System Non-Overridable Denylist')
                    : result.matchedRule
                      ? bi(
                          `命中规则：${result.matchedRule.name}`,
                          `Matched: ${result.matchedRule.name}`,
                        )
                      : bi('默认回落', 'Default Fallback')}
                </Tag>
              </Space>
              {testedAt && (
                <Text
                  className="pr-mono"
                  style={{ fontSize: 11, color: 'inherit', opacity: 0.85 }}
                >
                  {formatDateTime(testedAt)}
                </Text>
              )}
            </div>
            <Text style={{ fontSize: 13, color: 'inherit' }}>
              {result.nonOverridableBlocked && result.nonOverridableReason
                ? result.nonOverridableReason
                : meta.subtitle}
            </Text>
            {result.matchedRule && (
              <Space size={6} wrap>
                <Tag className="pr-mono" style={{ margin: 0 }}>
                  #{result.matchedRule.priority}
                </Tag>
                <Tag style={{ margin: 0 }}>{result.matchedRule.scope}</Tag>
                <Tag className="pr-mono" style={{ margin: 0 }}>
                  tool={result.matchedRule.toolPattern}
                </Tag>
                {result.matchedRule.commandPattern && (
                  <Tag className="pr-mono" style={{ margin: 0 }}>
                    cmd={result.matchedRule.commandPattern}
                  </Tag>
                )}
                {result.matchedRule.pathPrefix && (
                  <Tag className="pr-mono" style={{ margin: 0 }}>
                    path={result.matchedRule.pathPrefix}
                  </Tag>
                )}
                {result.matchedRule.hostPattern && (
                  <Tag className="pr-mono" style={{ margin: 0 }}>
                    host={result.matchedRule.hostPattern}
                  </Tag>
                )}
              </Space>
            )}
          </div>

          <div className="pr-trace-list" data-testid="pr-sim-trace-list">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Text strong style={{ fontSize: 13 }}>
                {bi(
                  `逐条规则求值轨迹（共检查 ${traceItems.length} 条）`,
                  `Step-by-step Evaluation Trace (${traceItems.length} rules checked)`,
                )}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {bi('按 priority 从小到大依次匹配', 'Evaluated in priority ASC order')}
              </Text>
            </div>

            {traceItems.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={bi('暂无可评估的启用规则', 'No enabled rules to evaluate')}
              />
            ) : (
              traceItems.map((entry, idx) => {
                const isWinner =
                  entry.matched &&
                  (!result.matchedRule || result.matchedRule.id === entry.ruleId);
                return (
                  <div
                    key={`${entry.ruleId}-${idx}`}
                    className="pr-trace-step"
                    data-testid={`pr-sim-trace-item-${entry.ruleId}`}
                  >
                    <div className="pr-trace-rail">
                      <div style={{ marginTop: 10 }}>{traceStepIcon(entry)}</div>
                      {idx < traceItems.length - 1 && (
                        <div className="pr-trace-line" aria-hidden="true" />
                      )}
                    </div>
                    <div
                      className={`pr-trace-card ${
                        entry.matched
                          ? `pr-trace-matched pr-effect-${entry.effect}`
                          : 'pr-trace-unmatched'
                      }`}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Space size={6} wrap>
                          <Badge
                            count={`P${entry.priority}`}
                            color={
                              entry.matched
                                ? 'var(--acf-color-primary)'
                                : 'var(--acf-color-text-tertiary)'
                            }
                          />
                          <Text strong style={{ fontSize: 13 }}>
                            {entry.name}
                          </Text>
                          {isWinner && (
                            <Tag color="blue" style={{ margin: 0, fontWeight: 600 }}>
                              {bi('优胜命中', 'Winning Match')}
                            </Tag>
                          )}
                          {entry.matched && !isWinner && (
                            <Tag color="cyan" style={{ margin: 0 }}>
                              {bi('命中', 'Matched')}
                            </Tag>
                          )}
                        </Space>
                        <Tag
                          color={effectTagColor(entry.effect)}
                          className="pr-mono"
                          style={{ margin: 0 }}
                        >
                          {effectLabel(entry.effect, bi)}
                        </Tag>
                      </div>
                      <Text style={{ fontSize: 12 }}>{entry.reason}</Text>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={bi(
            '输入待测工具调用上下文或点击上方快捷场景，点击「运行模拟」查看最终裁决与规则求值轨迹。',
            'Enter a tool call or choose a quick scenario above, then click Run Test to inspect the verdict and rule trace.',
          )}
        />
      )}
    </Drawer>
  );
}
