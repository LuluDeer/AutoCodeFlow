/**
 * `acf presence` — one-screen live presence overview for executors, personal
 * nodes, digital employees, and active sessions.
 *
 * Route:
 *   GET /presence/overview (ADMIN sees all; USER sees granted employees and
 *   owned/bound nodes; read-only).
 */
import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get } from '../client.js';
import { emitError, statusColor } from '../ui.js';

export interface PresencePersonalNode {
  id: string;
  source: 'node' | 'executor_binding';
  name: string | null;
  deviceFingerprint: string;
  ownerUserId: number | null;
  executorId: string | null;
  capabilityProfile: 'personal' | 'shared';
  status: string;
  online: boolean;
  busy: boolean;
  runningTaskCount: number;
  clientVersion: string | null;
  lastHeartbeatAt: string | null;
}

export interface PresenceExecutorSummary {
  online: number;
  offline: number;
  busy: number;
  total: number;
  heartbeatThresholdSeconds: number;
  personalNodes: PresencePersonalNode[];
}

export type EmployeePresenceState =
  | 'busy'
  | 'waiting_approval'
  | 'on_duty'
  | 'idle'
  | 'offline';

export interface PresenceEmployeeItem {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  employeeStatus: string;
  state: EmployeePresenceState;
  activeSessionCount: number;
  waitingApprovalCount: number;
  lastActivityAt: string | null;
  boundNodeOnline: boolean | null;
}

export interface PresenceActiveSession {
  sessionId: string;
  title: string | null;
  kind: string;
  status: string;
  waitingKind: string | null;
  waitingFor: string | null;
  pendingApprovalCount: number;
  employeeId: string | null;
  employeeName: string | null;
  startedAt: string | null;
  updatedAt: string;
}

export interface PresenceOverview {
  executors: PresenceExecutorSummary;
  employees: PresenceEmployeeItem[];
  activeSessions: PresenceActiveSession[];
  checkedAt: string;
  degraded: boolean;
  degradedSections: string[];
}

function formatEmployeeState(state: string): string {
  switch (state) {
    case 'waiting_approval':
      return chalk.yellow(state);
    case 'busy':
      return chalk.green(state);
    case 'on_duty':
      return chalk.cyan(state);
    case 'idle':
    case 'offline':
    default:
      return chalk.gray(state);
  }
}

function formatBoundNode(online: boolean | null): string {
  if (online === true) return chalk.green('online');
  if (online === false) return chalk.red('offline');
  return chalk.gray('-');
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function presenceCommand(): Command {
  return new Command('presence')
    .description(
      'One-screen live presence overview: executor pool, personal nodes, digital employees, and active sessions',
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (opts: { json?: boolean }) => {
      const spinner = ora('Fetching presence overview…').start();
      try {
        const data = await get<PresenceOverview>('/presence/overview');
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }

        const ex = data.executors ?? {
          online: 0,
          offline: 0,
          busy: 0,
          total: 0,
          heartbeatThresholdSeconds: 90,
          personalNodes: [],
        };
        const nodes = ex.personalNodes ?? [];
        const employees = data.employees ?? [];
        const sessions = data.activeSessions ?? [];

        console.log(
          chalk.bold('Executors: ') +
            chalk.green(`${ex.online} online`) +
            chalk.gray(` (${ex.busy} busy)`) +
            '  ' +
            chalk.gray(`${ex.offline} offline`) +
            '  ' +
            chalk.gray(`/ ${ex.total} total (heartbeat ≤ ${ex.heartbeatThresholdSeconds}s)`),
        );
        if (data.degraded) {
          const sections = data.degradedSections?.length
            ? data.degradedSections.join(', ')
            : 'partial';
          console.log(chalk.yellow(`⚠ Degraded sections: ${sections}`));
        }
        console.log(chalk.gray(`Checked at: ${formatTimestamp(data.checkedAt)}`));

        // Personal / bound nodes
        if (nodes.length > 0) {
          console.log('');
          console.log(chalk.bold(`Personal / Bound Nodes (${nodes.length})`));
          const nodeTable = new Table({
            head: ['Node', 'Profile', 'Status', 'Busy', 'Running', 'Version', 'Last Heartbeat'],
            style: { head: ['cyan'] },
          });
          for (const n of nodes) {
            const label = n.name || (n.deviceFingerprint ? n.deviceFingerprint.slice(0, 12) : n.id);
            const nodeStatus = n.online
              ? chalk.green('online')
              : chalk.gray(n.status || 'offline');
            nodeTable.push([
              label,
              n.capabilityProfile ?? '-',
              nodeStatus,
              n.busy ? chalk.yellow('yes') : chalk.gray('no'),
              String(n.runningTaskCount ?? 0),
              n.clientVersion ?? '-',
              formatTimestamp(n.lastHeartbeatAt),
            ]);
          }
          console.log(nodeTable.toString());
        } else {
          console.log(chalk.gray('\nPersonal / Bound Nodes: none'));
        }

        // Digital employees
        console.log('');
        console.log(chalk.bold(`Digital Employees (${employees.length})`));
        if (employees.length > 0) {
          const empTable = new Table({
            head: ['Employee', 'State', 'Active Sessions', 'Approvals', 'Bound Node', 'Last Activity'],
            style: { head: ['cyan'] },
          });
          for (const emp of employees) {
            const display = emp.title ? `${emp.name} (${emp.title})` : emp.name;
            empTable.push([
              display,
              formatEmployeeState(emp.state),
              String(emp.activeSessionCount ?? 0),
              emp.waitingApprovalCount > 0
                ? chalk.yellow(String(emp.waitingApprovalCount))
                : '0',
              formatBoundNode(emp.boundNodeOnline),
              formatTimestamp(emp.lastActivityAt),
            ]);
          }
          console.log(empTable.toString());
        } else {
          console.log(chalk.gray('No digital employees visible.'));
        }

        // Active sessions (only show table when non-empty to keep one-screen view crisp)
        if (sessions.length > 0) {
          console.log('');
          console.log(chalk.bold(`Active Sessions (${sessions.length})`));
          const sessTable = new Table({
            head: ['Session ID', 'Kind', 'Status', 'Employee', 'Approvals', 'Title'],
            style: { head: ['cyan'] },
          });
          for (const s of sessions) {
            sessTable.push([
              s.sessionId,
              s.kind,
              statusColor('agent_session', s.status)(s.status),
              s.employeeName ?? '-',
              s.pendingApprovalCount > 0
                ? chalk.yellow(String(s.pendingApprovalCount))
                : '0',
              s.title ?? '-',
            ]);
          }
          console.log(sessTable.toString());
        }
      } catch (e: unknown) {
        emitError('Failed to fetch presence overview', e, { spinner });
      }
    });
}
