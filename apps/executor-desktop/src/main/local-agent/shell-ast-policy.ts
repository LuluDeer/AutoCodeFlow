// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2103 > 900、parseShellCommandAst@L1203 函数体 483 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Fail-closed POSIX shell AST permission evaluator and persistent CWD sentinel helper.
 *
 * Design invariants:
 * - Zero Node.js / Electron runtime dependencies (pure TypeScript / ECMAScript).
 * - Default-deny / fail-closed: any unclosed quote, subshell, command/process
 *   substitution, redirect, variable/arithmetic expansion, background operator,
 *   multiline construct, non-allowlisted env override, unknown command, unknown
 *   flag, or destructive command evaluates to `readOnly: false`.
 * - Data-driven `SAFE_READONLY_COMMAND_FLAGS` table for auditable read-only
 *   command & flag policies.
 * - Pure persistent CWD sentinel wrapper & extractor guaranteeing captured
 *   `pwd -P` remains strictly within `workspaceRoot`.
 */

export const MAX_SHELL_COMMAND_LENGTH = 16_384;
export const MAX_AST_COMMANDS = 16;
export const MAX_ENV_VALUE_LENGTH = 128;

export const PWD_SENTINEL_PREFIX = '__ACF_PWD_SENTINEL_v1__:';

/**
 * Strict locale / color environment override allowlist ONLY.
 * Dangerous overrides (`TAR_OPTIONS`, `HOME`, `GIT_DIR`, `PATH`, `LD_PRELOAD`,
 * `PAGER`, `KUBECONFIG`, `NODE_OPTIONS`, etc.) fail closed.
 */
export const ALLOWED_READONLY_ENV_OVERRIDES: ReadonlySet<string> = new Set([
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LC_COLLATE',
  'LC_MESSAGES',
  'LC_TIME',
  'LC_NUMERIC',
  'NO_COLOR',
  'CLICOLOR',
  'CLICOLOR_FORCE',
  'FORCE_COLOR',
  'COLORTERM',
]);

const SAFE_ENV_VALUE_RE = /^[A-Za-z0-9._:@+-]*$/;
const ENV_ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const NUMERIC_SHORTHAND_RE = /^-[0-9]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const ANY_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^([A-Za-z]):([\\/])/;

export type ShellOperator = '|' | '&&' | '||' | ';';

export type ShellPolicyCode =
  | 'readonly_allowed'
  | 'empty_command'
  | 'command_too_long'
  | 'control_character'
  | 'multiline_command'
  | 'unclosed_quote'
  | 'unclosed_escape'
  | 'subshell'
  | 'compound_group'
  | 'command_substitution'
  | 'process_substitution'
  | 'arithmetic_expansion'
  | 'variable_expansion'
  | 'ansi_quoting'
  | 'output_redirect'
  | 'input_redirect'
  | 'heredoc_redirect'
  | 'background_execution'
  | 'unsupported_operator'
  | 'syntax_error'
  | 'too_many_commands'
  | 'env_only_assignment'
  | 'disallowed_env_override'
  | 'destructive_command'
  | 'command_not_allowlisted'
  | 'subcommand_required'
  | 'subcommand_not_allowlisted'
  | 'disallowed_flag'
  | 'missing_flag_value'
  | 'unsafe_command_args';

export interface ParsedEnvOverride {
  name: string;
  value: string;
  raw: string;
}

export interface ParsedSimpleCommand {
  envOverrides: ParsedEnvOverride[];
  command: string;
  args: string[];
  rawTokens: string[];
}

export interface ShellAstParseSuccess {
  ok: true;
  commands: ParsedSimpleCommand[];
  operators: ShellOperator[];
}

export interface ShellAstParseFailure {
  ok: false;
  code: ShellPolicyCode;
  reason: string;
}

export type ShellAstParseResult = ShellAstParseSuccess | ShellAstParseFailure;

export interface ShellPolicyEvaluation {
  readOnly: boolean;
  destructive: boolean;
  code: ShellPolicyCode;
  reason: string;
  commands: ParsedSimpleCommand[];
  operators: ShellOperator[];
}

export interface ArgValidationOk {
  ok: true;
}

export interface ArgValidationFail {
  ok: false;
  code: ShellPolicyCode;
  reason: string;
  destructive?: boolean;
}

export type ArgValidationResult = ArgValidationOk | ArgValidationFail;

export interface ReadonlyFlagPolicy {
  booleanFlags?: readonly string[];
  valueFlags?: readonly string[];
  optionalValueFlags?: readonly string[];
  /** Flags that consume two following arguments (e.g. `jq --arg name value`). */
  twoArgFlags?: readonly string[];
  /** Explicitly denied flags (for targeted diagnostics; unknown flags are also denied). */
  deniedFlags?: readonly string[];
  /** Allow POSIX short flag clustering like `-la` or `-n20` (default true; false for `find`). */
  allowShortFlagClustering?: boolean;
  /** Allow numeric shorthand flags like `-10` (`head -10`, `tail -20`, `git log -5`). */
  allowNumericShorthand?: boolean;
  /** Optional BSD bare option cluster as first arg (e.g. `ps aux`). */
  bsdOptionPattern?: RegExp;
  /** Minimum required positional arguments. */
  minPositionalArgs?: number;
  /** Optional semantic validator for command-specific argument rules. */
  validateArgs?: (
    positionals: readonly string[],
    rawArgs: readonly string[],
  ) => ArgValidationResult;
}

export interface ReadonlyCommandPolicy extends ReadonlyFlagPolicy {
  command: string;
  /** For multi-verb CLIs (`git`, `docker`, `kubectl`): flags allowed BEFORE the subcommand. */
  globalBooleanFlags?: readonly string[];
  globalValueFlags?: readonly string[];
  globalDeniedFlags?: readonly string[];
  subcommands?: Readonly<Record<string, ReadonlyFlagPolicy>>;
}

/**
 * Inspects a `jq` filter expression to fail closed on `env` builtin or `$ENV`
 * variable access (including inside `"\(...)"` string interpolations), while
 * still permitting ordinary JSON field access such as `.env` or `.config.env`.
 */
export function inspectJqFilterForEnvAccess(filter: string): ArgValidationResult {
  if (typeof filter !== 'string' || filter.trim() === '') {
    return {
      ok: false,
      code: 'unsafe_command_args',
      reason: 'jq filter expression must be a non-empty string',
    };
  }

  // Track nested contexts: top-level code vs string literal vs `\( ... )` interpolation.
  type Mode = 'code' | 'string';
  const modeStack: Mode[] = ['code'];
  const parenDepthStack: number[] = [];

  const isIdentStart = (ch: string): boolean => /[A-Za-z_]/.test(ch);
  const isIdentChar = (ch: string): boolean => /[A-Za-z0-9_]/.test(ch);

  let i = 0;
  const len = filter.length;
  let prevNonSpaceCodeChar = '';

  while (i < len) {
    const ch = filter[i];
    const currentMode = modeStack[modeStack.length - 1];

    if (currentMode === 'string') {
      if (ch === '\\') {
        if (i + 1 >= len) {
          return {
            ok: false,
            code: 'unsafe_command_args',
            reason: 'unterminated escape sequence in jq filter string',
          };
        }
        const next = filter[i + 1];
        if (next === '(') {
          // Enter jq string interpolation `\( ... )` as code context.
          modeStack.push('code');
          parenDepthStack.push(0);
          prevNonSpaceCodeChar = '(';
          i += 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        modeStack.pop();
        prevNonSpaceCodeChar = '"';
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }

    // Code mode
    if (ch === '#') {
      // jq comment runs to newline
      while (i < len && filter[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '"') {
      modeStack.push('string');
      i += 1;
      continue;
    }

    if (ch === '(') {
      if (parenDepthStack.length > 0) {
        parenDepthStack[parenDepthStack.length - 1] += 1;
      }
      prevNonSpaceCodeChar = '(';
      i += 1;
      continue;
    }

    if (ch === ')') {
      if (parenDepthStack.length > 0) {
        const depth = parenDepthStack[parenDepthStack.length - 1];
        if (depth === 0) {
          parenDepthStack.pop();
          modeStack.pop(); // return to enclosing string literal
          i += 1;
          continue;
        }
        parenDepthStack[parenDepthStack.length - 1] = depth - 1;
      }
      prevNonSpaceCodeChar = ')';
      i += 1;
      continue;
    }

    // `$ENV` check (always denied in code / interpolation context)
    if (ch === '$') {
      let j = i + 1;
      while (j < len && isIdentChar(filter[j])) j += 1;
      const varName = filter.slice(i + 1, j);
      if (varName === 'ENV') {
        return {
          ok: false,
          code: 'unsafe_command_args',
          reason: 'jq $ENV access is denied in read-only policy',
        };
      }
      prevNonSpaceCodeChar = '$';
      i = j;
      continue;
    }

    // Identifier check (`env` builtin denied unless immediate property access `.env`)
    if (isIdentStart(ch)) {
      const immediatePrev = i > 0 ? filter[i - 1] : '';
      let j = i + 1;
      while (j < len && isIdentChar(filter[j])) j += 1;
      const ident = filter.slice(i, j);
      if (ident === 'env') {
        // Allow strictly immediate `.env` JSON key access (no whitespace between `.` and `env`).
        if (immediatePrev !== '.') {
          return {
            ok: false,
            code: 'unsafe_command_args',
            reason: 'jq env builtin access is denied in read-only policy',
          };
        }
      }
      prevNonSpaceCodeChar = ident[ident.length - 1];
      i = j;
      continue;
    }

    if (!/\s/.test(ch)) {
      prevNonSpaceCodeChar = ch;
    }
    i += 1;
  }

  // Silence unused tracking variable warning while preserving context clarity.
  void prevNonSpaceCodeChar;

  // Fail closed on unclosed string or interpolation inside jq filter.
  if (modeStack.length !== 1 || parenDepthStack.length !== 0) {
    return {
      ok: false,
      code: 'unsafe_command_args',
      reason: 'unclosed string or interpolation in jq filter',
    };
  }

  return { ok: true };
}

const FIND_DENIED_PREDICATES: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fls',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-L',
  '-H',
  '-follow',
]);

const FIND_BOOLEAN_PREDICATES: ReadonlySet<string> = new Set([
  '-empty',
  '-readable',
  '-writable',
  '-executable',
  '-prune',
  '-print',
  '-print0',
  '-ls',
  '-not',
  '-and',
  '-or',
  '-a',
  '-o',
  '-true',
  '-false',
  '-xdev',
  '-mount',
  '-depth',
  '-d',
  '-P',
  '-E',
  '-s',
  '-daystart',
  '-ignore_readdir_race',
  '-noignore_readdir_race',
]);

const FIND_VALUE_PREDICATES: ReadonlySet<string> = new Set([
  '-name',
  '-iname',
  '-path',
  '-ipath',
  '-wholename',
  '-iwholename',
  '-lname',
  '-ilname',
  '-type',
  '-xtype',
  '-maxdepth',
  '-mindepth',
  '-size',
  '-mtime',
  '-mmin',
  '-ctime',
  '-cmin',
  '-atime',
  '-amin',
  '-newer',
  '-anewer',
  '-cnewer',
  '-perm',
  '-regex',
  '-iregex',
  '-regextype',
  '-links',
  '-inum',
  '-samefile',
  '-user',
  '-group',
]);

function validateFindArgs(
  _positionals: readonly string[],
  rawArgs: readonly string[],
): ArgValidationResult {
  let i = 0;
  while (i < rawArgs.length) {
    const tok = rawArgs[i];
    if (tok === '!' || tok === '(' || tok === ')') {
      i += 1;
      continue;
    }
    if (tok.startsWith('-')) {
      if (FIND_DENIED_PREDICATES.has(tok)) {
        const destructive = tok === '-delete' || tok === '-exec' || tok === '-execdir' || tok === '-ok' || tok === '-okdir';
        return {
          ok: false,
          code: destructive ? 'destructive_command' : 'disallowed_flag',
          reason: `find predicate "${tok}" is denied in read-only policy`,
          destructive,
        };
      }
      if (FIND_BOOLEAN_PREDICATES.has(tok)) {
        i += 1;
        continue;
      }
      if (FIND_VALUE_PREDICATES.has(tok)) {
        if (i + 1 >= rawArgs.length) {
          return {
            ok: false,
            code: 'missing_flag_value',
            reason: `find predicate "${tok}" requires an argument`,
          };
        }
        i += 2;
        continue;
      }
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `find predicate "${tok}" is not in read-only allowlist`,
      };
    }
    i += 1;
  }
  return { ok: true };
}

/**
 * Data-driven table of read-only commands and their strictly allowlisted flags.
 * Any command, subcommand, or flag absent from this table fails closed.
 */
export const SAFE_READONLY_COMMAND_FLAGS: Readonly<Record<string, ReadonlyCommandPolicy>> = Object.freeze({
  git: Object.freeze({
    command: 'git',
    globalBooleanFlags: ['--no-pager', '--no-optional-locks', '--literal-pathspecs'],
    globalValueFlags: [],
    globalDeniedFlags: [
      '-c',
      '-C',
      '--config-env',
      '--git-dir',
      '--work-tree',
      '--exec-path',
      '--namespace',
      '-p',
      '--paginate',
    ],
    subcommands: Object.freeze({
      status: Object.freeze({
        booleanFlags: [
          '-s',
          '--short',
          '-b',
          '--branch',
          '--show-stash',
          '-z',
          '--long',
          '-v',
          '--verbose',
          '--renames',
          '--no-renames',
          '--ahead-behind',
          '--no-ahead-behind',
          '--no-column',
        ],
        valueFlags: [],
        optionalValueFlags: [
          '--porcelain',
          '-u',
          '--untracked-files',
          '--ignored',
        ],
        deniedFlags: ['--output'],
      }),
      diff: Object.freeze({
        booleanFlags: [
          '--stat',
          '--numstat',
          '--shortstat',
          '--summary',
          '--name-only',
          '--name-status',
          '--cached',
          '--staged',
          '-p',
          '-u',
          '--patch',
          '-w',
          '--ignore-all-space',
          '-b',
          '--ignore-space-change',
          '--ignore-space-at-eol',
          '--ignore-blank-lines',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--compact-summary',
          '--check',
          '--raw',
          '--full-index',
          '--pickaxe-all',
          '--pickaxe-regex',
        ],
        valueFlags: ['-U', '--unified', '-S', '-G', '--diff-filter', '--word-diff-regex'],
        optionalValueFlags: [
          '--color',
          '--abbrev',
          '--word-diff',
          '-M',
          '--find-renames',
          '-C',
          '--find-copies',
          '--dirstat',
          '--relative',
        ],
        deniedFlags: ['--output', '--ext-diff', '--textconv', '--no-index'],
      }),
      log: Object.freeze({
        booleanFlags: [
          '--oneline',
          '--stat',
          '--numstat',
          '--shortstat',
          '--name-only',
          '--name-status',
          '--graph',
          '--no-decorate',
          '--all',
          '--branches',
          '--tags',
          '--remotes',
          '--first-parent',
          '--merges',
          '--no-merges',
          '--reverse',
          '--topo-order',
          '--date-order',
          '--author-date-order',
          '--abbrev-commit',
          '--no-abbrev-commit',
          '--all-match',
          '-i',
          '--regexp-ignore-case',
          '-F',
          '--fixed-strings',
          '-E',
          '--extended-regexp',
          '-p',
          '--patch',
          '--no-patch',
          '-s',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--follow',
          '--ancestry-path',
          '--simplify-by-decoration',
        ],
        valueFlags: [
          '-n',
          '--max-count',
          '--skip',
          '--date',
          '--format',
          '--since',
          '--after',
          '--until',
          '--before',
          '--author',
          '--committer',
          '--grep',
          '-S',
          '-G',
          '-L',
          '-U',
          '--unified',
        ],
        optionalValueFlags: ['--decorate', '--pretty', '--abbrev', '--color'],
        deniedFlags: ['--output', '--ext-diff', '--textconv'],
        allowNumericShorthand: true,
      }),
      show: Object.freeze({
        booleanFlags: [
          '--stat',
          '--numstat',
          '--shortstat',
          '--name-only',
          '--name-status',
          '--oneline',
          '-p',
          '--patch',
          '--no-patch',
          '-s',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--abbrev-commit',
          '--raw',
          '-w',
          '--ignore-all-space',
          '-b',
          '--ignore-space-change',
        ],
        valueFlags: ['--format', '-U', '--unified', '--date'],
        optionalValueFlags: ['--pretty', '--color', '--abbrev'],
        deniedFlags: ['--output', '--ext-diff', '--textconv'],
      }),
    }),
  }),

  rg: Object.freeze({
    command: 'rg',
    booleanFlags: [
      '-i',
      '--ignore-case',
      '-s',
      '--case-sensitive',
      '-S',
      '--smart-case',
      '-F',
      '--fixed-strings',
      '-w',
      '--word-regexp',
      '-x',
      '--line-regexp',
      '-n',
      '--line-number',
      '-N',
      '--no-line-number',
      '-H',
      '--with-filename',
      '-I',
      '--no-filename',
      '-l',
      '--files-with-matches',
      '--files-without-match',
      '--files',
      '-c',
      '--count',
      '--count-matches',
      '-v',
      '--invert-match',
      '-o',
      '--only-matching',
      '-q',
      '--quiet',
      '--hidden',
      '--no-ignore',
      '--no-ignore-vcs',
      '--no-ignore-dot',
      '--no-ignore-global',
      '--no-heading',
      '--heading',
      '--vimgrep',
      '--json',
      '--stats',
      '--column',
      '-b',
      '--byte-offset',
      '-U',
      '--multiline',
      '--multiline-dotall',
      '-P',
      '--pcre2',
      '--no-messages',
      '--no-config',
      '--trim',
      '--passthru',
      '--type-list',
      '-V',
      '--version',
    ],
    valueFlags: [
      '-e',
      '--regexp',
      '-g',
      '--glob',
      '--iglob',
      '-t',
      '--type',
      '-T',
      '--type-not',
      '-m',
      '--max-count',
      '-A',
      '--after-context',
      '-B',
      '--before-context',
      '-C',
      '--context',
      '--max-depth',
      '--max-columns',
      '--max-filesize',
      '--color',
      '--colors',
      '--sort',
      '--sortr',
      '-E',
      '--encoding',
      '-j',
      '--threads',
      '--context-separator',
      '--field-context-separator',
      '--field-match-separator',
      '--path-separator',
      '--engine',
    ],
    deniedFlags: [
      '--pre',
      '--pre-glob',
      '--hostname-bin',
      '-z',
      '--search-zip',
      '-f',
      '--file',
      '-L',
      '--follow',
    ],
  }),

  ls: Object.freeze({
    command: 'ls',
    booleanFlags: [
      '-a',
      '--all',
      '-A',
      '--almost-all',
      '-l',
      '-h',
      '--human-readable',
      '-1',
      '-r',
      '--reverse',
      '-t',
      '-S',
      '-X',
      '-U',
      '-d',
      '--directory',
      '-F',
      '--classify',
      '-p',
      '-R',
      '--recursive',
      '-i',
      '--inode',
      '-s',
      '--size',
      '-n',
      '--numeric-uid-gid',
      '-G',
      '--group-directories-first',
      '--full-time',
      '--file-type',
      '-k',
      '-m',
      '-C',
      '-x',
      '-Q',
      '--quote-name',
      '-b',
      '--escape',
    ],
    valueFlags: ['--time-style', '--indicator-style', '--sort'],
    optionalValueFlags: ['--color'],
    deniedFlags: ['-L', '--dereference'],
  }),

  cat: Object.freeze({
    command: 'cat',
    booleanFlags: [
      '-n',
      '--number',
      '-b',
      '--number-nonblank',
      '-s',
      '--squeeze-blank',
      '-E',
      '--show-ends',
      '-T',
      '--show-tabs',
      '-v',
      '--show-nonprinting',
      '-A',
      '--show-all',
      '-e',
      '-t',
      '-u',
    ],
    valueFlags: [],
  }),

  head: Object.freeze({
    command: 'head',
    booleanFlags: ['-q', '--quiet', '--silent', '-v', '--verbose', '-z', '--zero-terminated'],
    valueFlags: ['-n', '--lines', '-c', '--bytes'],
    allowNumericShorthand: true,
  }),

  tail: Object.freeze({
    command: 'tail',
    booleanFlags: ['-q', '--quiet', '--silent', '-v', '--verbose', '-z', '--zero-terminated'],
    valueFlags: ['-n', '--lines', '-c', '--bytes'],
    deniedFlags: ['-f', '-F', '--follow', '--retry', '--pid', '-s', '--sleep-interval'],
    allowNumericShorthand: true,
  }),

  ps: Object.freeze({
    command: 'ps',
    booleanFlags: [
      '-e',
      '-A',
      '-a',
      '-f',
      '-F',
      '-l',
      '-w',
      '-x',
      '-H',
      '--forest',
      '--no-headers',
      '--headers',
      '-T',
      '-L',
      '-m',
    ],
    valueFlags: ['-p', '--pid', '-u', '-U', '--user', '-o', '--format', '-C', '--sort', '-g', '-G', '-s', '-t'],
    bsdOptionPattern: /^[auxeflwTH]+$/,
  }),

  docker: Object.freeze({
    command: 'docker',
    globalBooleanFlags: [],
    globalValueFlags: [],
    globalDeniedFlags: [
      '-H',
      '--host',
      '--config',
      '-c',
      '--context',
      '--tls',
      '--tlsverify',
      '--tlscacert',
      '--tlscert',
      '--tlskey',
    ],
    subcommands: Object.freeze({
      ps: Object.freeze({
        booleanFlags: ['-a', '--all', '-q', '--quiet', '-s', '--size', '-l', '--latest', '--no-trunc'],
        valueFlags: ['-n', '--last', '-f', '--filter', '--format'],
      }),
      logs: Object.freeze({
        booleanFlags: ['-t', '--timestamps', '--details'],
        valueFlags: ['-n', '--tail', '--since', '--until'],
        deniedFlags: ['-f', '--follow'],
      }),
      inspect: Object.freeze({
        booleanFlags: ['-s', '--size'],
        valueFlags: ['-f', '--format', '--type'],
      }),
    }),
  }),

  kubectl: Object.freeze({
    command: 'kubectl',
    globalBooleanFlags: [],
    globalValueFlags: ['-n', '--namespace'],
    globalDeniedFlags: [
      '--kubeconfig',
      '-s',
      '--server',
      '--token',
      '--username',
      '--password',
      '--client-certificate',
      '--client-key',
      '--certificate-authority',
      '--as',
      '--as-group',
      '--as-uid',
      '--context',
      '--cluster',
      '--user',
      '--insecure-skip-tls-verify',
      '--cache-dir',
    ],
    subcommands: Object.freeze({
      get: Object.freeze({
        booleanFlags: [
          '-A',
          '--all-namespaces',
          '--show-labels',
          '--show-kind',
          '--no-headers',
          '--ignore-not-found',
        ],
        valueFlags: [
          '-n',
          '--namespace',
          '-o',
          '--output',
          '-l',
          '--selector',
          '--field-selector',
          '--sort-by',
          '--chunk-size',
          '-L',
          '--label-columns',
        ],
        deniedFlags: [
          '-w',
          '--watch',
          '--watch-only',
          '--raw',
          '--kubeconfig',
          '--server',
          '--token',
          '--context',
        ],
      }),
      describe: Object.freeze({
        booleanFlags: ['-A', '--all-namespaces', '--show-events'],
        valueFlags: ['-n', '--namespace', '-l', '--selector', '--chunk-size'],
        deniedFlags: ['--kubeconfig', '--server', '--token', '--context'],
      }),
      logs: Object.freeze({
        booleanFlags: [
          '--all-containers',
          '--prefix',
          '-p',
          '--previous',
          '--timestamps',
          '--ignore-errors',
        ],
        valueFlags: [
          '-n',
          '--namespace',
          '-c',
          '--container',
          '--tail',
          '--since',
          '--since-time',
          '--limit-bytes',
          '--max-log-requests',
          '-l',
          '--selector',
        ],
        deniedFlags: ['-f', '--follow', '--kubeconfig', '--server', '--token', '--context'],
      }),
    }),
  }),

  find: Object.freeze({
    command: 'find',
    allowShortFlagClustering: false,
    deniedFlags: Array.from(FIND_DENIED_PREDICATES),
    validateArgs: validateFindArgs,
  }),

  jq: Object.freeze({
    command: 'jq',
    booleanFlags: [
      '-r',
      '--raw-output',
      '-R',
      '--raw-input',
      '-s',
      '--slurp',
      '-c',
      '--compact-output',
      '-S',
      '--sort-keys',
      '-e',
      '--exit-status',
      '-n',
      '--null-input',
      '-a',
      '--ascii-output',
      '-j',
      '--join-output',
      '-C',
      '--color-output',
      '-M',
      '--monochrome-output',
      '--tab',
      '-0',
      '--raw-output0',
    ],
    valueFlags: ['--indent'],
    twoArgFlags: ['--arg', '--argjson'],
    deniedFlags: ['-f', '--from-file', '--rawfile', '--slurpfile', '--argfile', '-L'],
    minPositionalArgs: 1,
    validateArgs: (positionals: readonly string[]): ArgValidationResult => {
      if (positionals.length < 1) {
        return {
          ok: false,
          code: 'unsafe_command_args',
          reason: 'jq requires a filter expression',
        };
      }
      return inspectJqFilterForEnvAccess(positionals[0]);
    },
  }),
});

/** Always-destructive or high-risk mutating command names. */
const DESTRUCTIVE_COMMANDS: ReadonlySet<string> = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'mkfs',
  'fdisk',
  'parted',
  'dd',
  'diskutil',
  'format',
  'chmod',
  'chown',
  'chgrp',
  'mv',
  'cp',
  'install',
  'ln',
  'truncate',
  'tee',
  'kill',
  'killall',
  'pkill',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'init',
  'systemctl',
  'launchctl',
  'sudo',
  'su',
  'doas',
  'curl',
  'wget',
  'nc',
  'netcat',
  'socat',
  'scp',
  'rsync',
  'sftp',
  'ftp',
  'ssh',
  'eval',
  'exec',
]);

const DESTRUCTIVE_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  git: new Set([
    'reset',
    'clean',
    'push',
    'checkout',
    'restore',
    'switch',
    'rebase',
    'merge',
    'cherry-pick',
    'commit',
    'revert',
    'rm',
    'mv',
    'gc',
    'prune',
    'config',
    'remote',
    'filter-branch',
    'init',
    'clone',
    'fetch',
    'pull',
    'am',
    'apply',
    'worktree',
  ]),
  docker: new Set([
    'rm',
    'rmi',
    'kill',
    'stop',
    'prune',
    'exec',
    'run',
    'build',
    'push',
    'pull',
    'cp',
    'commit',
    'system',
    'volume',
    'network',
    'compose',
  ]),
  kubectl: new Set([
    'delete',
    'apply',
    'replace',
    'patch',
    'edit',
    'exec',
    'run',
    'create',
    'scale',
    'rollout',
    'drain',
    'cordon',
    'taint',
    'label',
    'annotate',
    'cp',
    'port-forward',
    'proxy',
    'set',
  ]),
};

/** Shell reserved keywords / wrappers that must never be treated as safe read-only commands. */
const RESERVED_SHELL_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'select',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'function',
  'coproc',
  'time',
  '!',
  'source',
  '.',
  'export',
  'unset',
  'alias',
  'unalias',
  'readonly',
  'declare',
  'typeset',
  'local',
  'set',
  'shopt',
  'builtin',
  'command',
  'env',
  'xargs',
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'ksh',
  'csh',
  'cmd',
  'powershell',
  'pwsh',
]);

type LexToken =
  | { kind: 'word'; value: string; quoted: boolean }
  | { kind: 'op'; value: ShellOperator };

function isExpansionTrigger(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9_@*#?$!-]/.test(ch);
}

/**
 * Quote-aware POSIX shell tokenizer & AST command splitter.
 * Fails closed on unclosed quotes/escapes, subshells, command/process
 * substitutions, redirects, variable/arithmetic expansions, backgrounding,
 * compound groups, and multiline constructs.
 */
export function parseShellCommandAst(command: string): ShellAstParseResult {
  if (typeof command !== 'string' || command.trim() === '') {
    return {
      ok: false,
      code: 'empty_command',
      reason: 'Shell command is empty',
    };
  }
  if (command.length > MAX_SHELL_COMMAND_LENGTH) {
    return {
      ok: false,
      code: 'command_too_long',
      reason: `Shell command exceeds ${MAX_SHELL_COMMAND_LENGTH} character limit`,
    };
  }
  if (command.includes('\n') || command.includes('\r')) {
    return {
      ok: false,
      code: 'multiline_command',
      reason: 'Multiline shell commands fail closed in read-only AST policy',
    };
  }
  if (CONTROL_CHAR_RE.test(command)) {
    return {
      ok: false,
      code: 'control_character',
      reason: 'Shell command contains disallowed control characters',
    };
  }

  const tokens: LexToken[] = [];
  let i = 0;
  const len = command.length;

  const isWhitespace = (ch: string): boolean => ch === ' ' || ch === '\t';

  while (i < len) {
    // Skip spaces / tabs
    while (i < len && isWhitespace(command[i])) i += 1;
    if (i >= len) break;

    const ch = command[i];

    // Comments outside quotes fail closed to prevent parser differentials.
    if (ch === '#') {
      return {
        ok: false,
        code: 'unsupported_operator',
        reason: 'Shell comments fail closed in read-only AST policy',
      };
    }

    // Subshells `(...)`
    if (ch === '(' || ch === ')') {
      return {
        ok: false,
        code: 'subshell',
        reason: `Subshell token "${ch}" fails closed in read-only policy`,
      };
    }

    // Command substitution via backticks
    if (ch === '`') {
      return {
        ok: false,
        code: 'command_substitution',
        reason: 'Backtick command substitution fails closed in read-only policy',
      };
    }

    // Process substitution `<(` / `>(` and redirects `<`, `>`, `<<`, `<<<`, `>>`, `>|`, `>&`, `<>`
    if (ch === '<') {
      if (command[i + 1] === '(') {
        return {
          ok: false,
          code: 'process_substitution',
          reason: 'Process substitution "<(" fails closed in read-only policy',
        };
      }
      if (command[i + 1] === '<') {
        return {
          ok: false,
          code: 'heredoc_redirect',
          reason: 'Heredoc/here-string redirect fails closed in read-only policy',
        };
      }
      if (command[i + 1] === '>') {
        return {
          ok: false,
          code: 'output_redirect',
          reason: 'Read-write redirect "<>" fails closed in read-only policy',
        };
      }
      return {
        ok: false,
        code: 'input_redirect',
        reason: 'Input redirect "<" fails closed in read-only policy',
      };
    }

    if (ch === '>') {
      if (command[i + 1] === '(') {
        return {
          ok: false,
          code: 'process_substitution',
          reason: 'Process substitution ">(" fails closed in read-only policy',
        };
      }
      return {
        ok: false,
        code: 'output_redirect',
        reason: 'Output redirect ">" / ">>" fails closed in read-only policy',
      };
    }

    // Operators: `|`, `||`, `|&`, `&`, `&&`, `&>`, `;`, `;;`
    if (ch === '|') {
      if (command[i + 1] === '&') {
        return {
          ok: false,
          code: 'output_redirect',
          reason: 'Stderr pipe "|&" fails closed in read-only policy',
        };
      }
      if (command[i + 1] === '|') {
        tokens.push({ kind: 'op', value: '||' });
        i += 2;
        continue;
      }
      tokens.push({ kind: 'op', value: '|' });
      i += 1;
      continue;
    }

    if (ch === '&') {
      if (command[i + 1] === '&') {
        tokens.push({ kind: 'op', value: '&&' });
        i += 2;
        continue;
      }
      if (command[i + 1] === '>') {
        return {
          ok: false,
          code: 'output_redirect',
          reason: 'Combined output redirect "&>" fails closed in read-only policy',
        };
      }
      return {
        ok: false,
        code: 'background_execution',
        reason: 'Background execution operator "&" fails closed in read-only policy',
      };
    }

    if (ch === ';') {
      if (command[i + 1] === ';' || command[i + 1] === '&') {
        return {
          ok: false,
          code: 'unsupported_operator',
          reason: 'Case/unsupported semicolon operator fails closed in read-only policy',
        };
      }
      tokens.push({ kind: 'op', value: ';' });
      i += 1;
      continue;
    }

    // Compound groups `{` `}` or brace expansion outside quotes
    if (ch === '{' || ch === '}') {
      return {
        ok: false,
        code: 'compound_group',
        reason: `Unquoted brace "${ch}" fails closed in read-only policy`,
      };
    }

    // Read a single word (may mix unquoted segments, `'...'`, `"..."`, and `\x`)
    let word = '';
    let quoted = false;
    let allDigitsUnquoted = true;

    while (i < len) {
      const c = command[i];

      if (isWhitespace(c)) break;

      // Metacharacter terminators
      if (c === '|' || c === '&' || c === ';') break;

      // Numeric fd redirect like `2>err`, `2>&1`, `1>>out`, `0<in`
      if ((c === '>' || c === '<') && allDigitsUnquoted && word.length > 0 && /^[0-9]+$/.test(word)) {
        return {
          ok: false,
          code: c === '>' ? 'output_redirect' : 'input_redirect',
          reason: `File descriptor redirect "${word}${c}" fails closed in read-only policy`,
        };
      }
      if (c === '>' || c === '<') {
        // Handle mid-word redirect immediately in next outer loop iteration or fail now
        if (c === '>' && command[i + 1] === '(') {
          return { ok: false, code: 'process_substitution', reason: 'Process substitution ">(" fails closed' };
        }
        if (c === '<' && command[i + 1] === '(') {
          return { ok: false, code: 'process_substitution', reason: 'Process substitution "<(" fails closed' };
        }
        return {
          ok: false,
          code: c === '>' ? 'output_redirect' : (command[i + 1] === '<' ? 'heredoc_redirect' : 'input_redirect'),
          reason: `Redirect "${c}" fails closed in read-only policy`,
        };
      }

      if (c === '(' || c === ')') {
        return {
          ok: false,
          code: 'subshell',
          reason: `Unquoted parenthesis "${c}" fails closed in read-only policy`,
        };
      }

      if (c === '{' || c === '}') {
        return {
          ok: false,
          code: 'compound_group',
          reason: `Unquoted brace "${c}" fails closed in read-only policy`,
        };
      }

      if (c === '`') {
        return {
          ok: false,
          code: 'command_substitution',
          reason: 'Backtick command substitution fails closed in read-only policy',
        };
      }

      // Single-quoted literal span
      if (c === '\'') {
        quoted = true;
        allDigitsUnquoted = false;
        i += 1;
        const start = i;
        while (i < len && command[i] !== '\'') i += 1;
        if (i >= len) {
          return {
            ok: false,
            code: 'unclosed_quote',
            reason: 'Unclosed single quote fails closed in read-only policy',
          };
        }
        word += command.slice(start, i);
        i += 1;
        continue;
      }

      // Double-quoted span (checks for `$(`, `` ` ``, `$((`, `$VAR`, `${...}`)
      if (c === '"') {
        quoted = true;
        allDigitsUnquoted = false;
        i += 1;
        let closed = false;
        while (i < len) {
          const dc = command[i];
          if (dc === '"') {
            closed = true;
            i += 1;
            break;
          }
          if (dc === '\\') {
            if (i + 1 >= len) {
              return {
                ok: false,
                code: 'unclosed_escape',
                reason: 'Unclosed escape inside double quotes fails closed',
              };
            }
            const next = command[i + 1];
            // In POSIX double quotes, backslash escapes `$`, `` ` ``, `"`, `\`.
            if (next === '$' || next === '`' || next === '"' || next === '\\') {
              word += next;
            } else {
              word += '\\' + next;
            }
            i += 2;
            continue;
          }
          if (dc === '`') {
            return {
              ok: false,
              code: 'command_substitution',
              reason: 'Backtick command substitution inside double quotes fails closed',
            };
          }
          if (dc === '$') {
            const next = command[i + 1];
            if (next === '(') {
              if (command[i + 2] === '(') {
                return {
                  ok: false,
                  code: 'arithmetic_expansion',
                  reason: 'Arithmetic expansion "$((" inside double quotes fails closed',
                };
              }
              return {
                ok: false,
                code: 'command_substitution',
                reason: 'Command substitution "$(" inside double quotes fails closed',
              };
            }
            if (next === '{' || isExpansionTrigger(next)) {
              return {
                ok: false,
                code: 'variable_expansion',
                reason: 'Variable expansion inside double quotes fails closed',
              };
            }
            // Literal `$` (e.g. end-of-regex `"foo$"` before closing quote or space)
            word += '$';
            i += 1;
            continue;
          }
          word += dc;
          i += 1;
        }
        if (!closed) {
          return {
            ok: false,
            code: 'unclosed_quote',
            reason: 'Unclosed double quote fails closed in read-only policy',
          };
        }
        continue;
      }

      // Backslash escape outside quotes
      if (c === '\\') {
        allDigitsUnquoted = false;
        if (i + 1 >= len) {
          return {
            ok: false,
            code: 'unclosed_escape',
            reason: 'Trailing backslash escape fails closed in read-only policy',
          };
        }
        word += command[i + 1];
        i += 2;
        continue;
      }

      // Unquoted `$` checks
      if (c === '$') {
        allDigitsUnquoted = false;
        const next = command[i + 1];
        if (next === '(') {
          if (command[i + 2] === '(') {
            return {
              ok: false,
              code: 'arithmetic_expansion',
              reason: 'Arithmetic expansion "$((" fails closed in read-only policy',
            };
          }
          return {
            ok: false,
            code: 'command_substitution',
            reason: 'Command substitution "$(" fails closed in read-only policy',
          };
        }
        if (next === '\'' || next === '"') {
          return {
            ok: false,
            code: 'ansi_quoting',
            reason: 'ANSI-C / locale quoting ($\'...\' / $"...") fails closed in read-only policy',
          };
        }
        if (next === '{' || isExpansionTrigger(next)) {
          return {
            ok: false,
            code: 'variable_expansion',
            reason: 'Shell variable expansion fails closed in read-only policy',
          };
        }
        word += '$';
        i += 1;
        continue;
      }

      if (c < '0' || c > '9') {
        allDigitsUnquoted = false;
      }
      word += c;
      i += 1;
    }

    tokens.push({ kind: 'word', value: word, quoted });
  }

  if (tokens.length === 0) {
    return {
      ok: false,
      code: 'empty_command',
      reason: 'Shell command contains no executable tokens',
    };
  }

  // Split token stream into AST simple commands + operators
  const commands: ParsedSimpleCommand[] = [];
  const operators: ShellOperator[] = [];
  let currentWords: Array<{ value: string; quoted: boolean }> = [];

  const flushSegment = (): ShellAstParseFailure | null => {
    if (currentWords.length === 0) {
      return {
        ok: false,
        code: 'syntax_error',
        reason: 'Empty command segment around shell operator',
      };
    }
    const envOverrides: ParsedEnvOverride[] = [];
    let idx = 0;
    while (idx < currentWords.length) {
      const tok = currentWords[idx];
      // Leading unquoted `NAME=VALUE` (or value-quoted `NAME="val"`) before command name.
      // Note: if the whole token started with quotes (e.g. `"FOO=1"`), it's a command name not an env override.
      const eqPos = tok.value.indexOf('=');
      if (eqPos > 0) {
        const match = ENV_ASSIGNMENT_RE.exec(tok.value);
        if (match) {
          envOverrides.push({
            name: match[1],
            value: match[2],
            raw: tok.value,
          });
          idx += 1;
          continue;
        }
      }
      break;
    }

    if (idx >= currentWords.length) {
      return {
        ok: false,
        code: 'env_only_assignment',
        reason: 'Environment assignment without command mutates shell state',
      };
    }

    const commandName = currentWords[idx].value;
    const args = currentWords.slice(idx + 1).map((w) => w.value);
    const rawTokens = currentWords.map((w) => w.value);
    commands.push({
      envOverrides,
      command: commandName,
      args,
      rawTokens,
    });
    currentWords = [];
    return null;
  };

  for (const token of tokens) {
    if (token.kind === 'op') {
      const err = flushSegment();
      if (err) return err;
      operators.push(token.value);
    } else {
      currentWords.push({ value: token.value, quoted: token.quoted });
    }
  }

  const finalErr = flushSegment();
  if (finalErr) return finalErr;

  if (commands.length > MAX_AST_COMMANDS) {
    return {
      ok: false,
      code: 'too_many_commands',
      reason: `Command chain exceeds ${MAX_AST_COMMANDS} simple commands`,
    };
  }

  return { ok: true, commands, operators };
}

function normalizeCommandBasename(rawCommand: string): {
  base: string;
  hasExplicitPath: boolean;
} {
  const hasSlash = rawCommand.includes('/') || rawCommand.includes('\\');
  if (!hasSlash) {
    return { base: rawCommand, hasExplicitPath: false };
  }
  const parts = rawCommand.split(/[\\/]/);
  return { base: parts[parts.length - 1] ?? rawCommand, hasExplicitPath: true };
}

function isSegmentDestructive(segment: ParsedSimpleCommand): boolean {
  const { base } = normalizeCommandBasename(segment.command);
  if (DESTRUCTIVE_COMMANDS.has(base)) return true;

  const subSet = DESTRUCTIVE_SUBCOMMANDS[base];
  if (subSet) {
    // Locate first non-flag token as subcommand
    for (const arg of segment.args) {
      if (arg === '--') break;
      if (arg.startsWith('-')) continue;
      if (subSet.has(arg)) return true;
      break;
    }
  }

  if (base === 'find') {
    for (const arg of segment.args) {
      if (
        arg === '-delete' ||
        arg === '-exec' ||
        arg === '-execdir' ||
        arg === '-ok' ||
        arg === '-okdir'
      ) {
        return true;
      }
    }
  }

  return false;
}

function validateFlagsAgainstPolicy(
  commandLabel: string,
  args: readonly string[],
  policy: ReadonlyFlagPolicy,
): ArgValidationResult {
  const boolSet = new Set(policy.booleanFlags ?? []);
  const valSet = new Set(policy.valueFlags ?? []);
  const optValSet = new Set(policy.optionalValueFlags ?? []);
  const twoArgSet = new Set(policy.twoArgFlags ?? []);
  const deniedSet = new Set(policy.deniedFlags ?? []);
  const allowClustering = policy.allowShortFlagClustering !== false;

  // If command has a bespoke raw-arg validator (like `find`), run it directly.
  if (policy.validateArgs && !policy.booleanFlags && !policy.valueFlags && !policy.twoArgFlags) {
    return policy.validateArgs(args, args);
  }

  const positionals: string[] = [];
  let endOfOptions = false;
  let i = 0;

  while (i < args.length) {
    const tok = args[i];

    if (endOfOptions) {
      positionals.push(tok);
      i += 1;
      continue;
    }

    if (tok === '--') {
      endOfOptions = true;
      i += 1;
      continue;
    }

    // Bare BSD option cluster (e.g. `ps aux`) only as first argument before any positional.
    if (
      positionals.length === 0 &&
      i === 0 &&
      !tok.startsWith('-') &&
      policy.bsdOptionPattern &&
      policy.bsdOptionPattern.test(tok)
    ) {
      i += 1;
      continue;
    }

    if (!tok.startsWith('-') || tok === '-') {
      positionals.push(tok);
      i += 1;
      continue;
    }

    // Numeric shorthand flag (e.g. `head -20`, `tail -10`, `git log -5`)
    if (policy.allowNumericShorthand && NUMERIC_SHORTHAND_RE.test(tok)) {
      i += 1;
      continue;
    }

    // Long flag `--foo` or `--foo=bar`
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      const flagName = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;

      if (deniedSet.has(flagName)) {
        return {
          ok: false,
          code: 'disallowed_flag',
          reason: `${commandLabel}: flag "${flagName}" is explicitly denied in read-only policy`,
        };
      }
      if (eqIdx >= 0) {
        if (valSet.has(flagName) || optValSet.has(flagName)) {
          i += 1;
          continue;
        }
        return {
          ok: false,
          code: 'disallowed_flag',
          reason: `${commandLabel}: flag "${flagName}" is not allowed with "=value"`,
        };
      }
      if (boolSet.has(flagName) || optValSet.has(flagName)) {
        i += 1;
        continue;
      }
      if (valSet.has(flagName)) {
        if (i + 1 >= args.length) {
          return {
            ok: false,
            code: 'missing_flag_value',
            reason: `${commandLabel}: flag "${flagName}" requires a value`,
          };
        }
        i += 2;
        continue;
      }
      if (twoArgSet.has(flagName)) {
        if (i + 2 >= args.length) {
          return {
            ok: false,
            code: 'missing_flag_value',
            reason: `${commandLabel}: flag "${flagName}" requires two arguments`,
          };
        }
        i += 3;
        continue;
      }
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `${commandLabel}: flag "${flagName}" is not in read-only allowlist`,
      };
    }

    // Short flag `-x` or clustered `-la` or attached value `-n20`
    if (deniedSet.has(tok)) {
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `${commandLabel}: flag "${tok}" is explicitly denied in read-only policy`,
      };
    }
    if (boolSet.has(tok) || optValSet.has(tok)) {
      i += 1;
      continue;
    }
    if (valSet.has(tok)) {
      if (i + 1 >= args.length) {
        return {
          ok: false,
          code: 'missing_flag_value',
          reason: `${commandLabel}: flag "${tok}" requires a value`,
        };
      }
      i += 2;
      continue;
    }
    if (twoArgSet.has(tok)) {
      if (i + 2 >= args.length) {
        return {
          ok: false,
          code: 'missing_flag_value',
          reason: `${commandLabel}: flag "${tok}" requires two arguments`,
        };
      }
      i += 3;
      continue;
    }

    if (!allowClustering || tok.length <= 2) {
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `${commandLabel}: flag "${tok}" is not in read-only allowlist`,
      };
    }

    // Expand POSIX short flag cluster `-abc` or `-n20`
    let consumedNext = false;
    for (let cIdx = 1; cIdx < tok.length; cIdx += 1) {
      const single = `-${tok[cIdx]}`;
      if (deniedSet.has(single)) {
        return {
          ok: false,
          code: 'disallowed_flag',
          reason: `${commandLabel}: flag "${single}" in "${tok}" is explicitly denied in read-only policy`,
        };
      }
      if (boolSet.has(single)) {
        continue;
      }
      if (valSet.has(single) || optValSet.has(single)) {
        // Remaining characters in cluster (if any) are attached value; otherwise consume next arg if required.
        if (cIdx === tok.length - 1 && valSet.has(single)) {
          if (i + 1 >= args.length) {
            return {
              ok: false,
              code: 'missing_flag_value',
              reason: `${commandLabel}: flag "${single}" requires a value`,
            };
          }
          consumedNext = true;
        }
        break;
      }
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `${commandLabel}: flag "${single}" in "${tok}" is not in read-only allowlist`,
      };
    }

    i += consumedNext ? 2 : 1;
  }

  if (policy.minPositionalArgs !== undefined && positionals.length < policy.minPositionalArgs) {
    return {
      ok: false,
      code: 'unsafe_command_args',
      reason: `${commandLabel}: requires at least ${policy.minPositionalArgs} positional argument(s)`,
    };
  }

  if (policy.validateArgs) {
    return policy.validateArgs(positionals, args);
  }

  return { ok: true };
}

function evaluateSimpleCommand(segment: ParsedSimpleCommand): ArgValidationResult {
  // 1. Strict locale/color env override allowlist ONLY
  for (const env of segment.envOverrides) {
    if (!ALLOWED_READONLY_ENV_OVERRIDES.has(env.name)) {
      return {
        ok: false,
        code: 'disallowed_env_override',
        reason: `Environment override "${env.name}" is not in strict locale/color allowlist`,
      };
    }
    if (env.value.length > MAX_ENV_VALUE_LENGTH || !SAFE_ENV_VALUE_RE.test(env.value)) {
      return {
        ok: false,
        code: 'disallowed_env_override',
        reason: `Environment override "${env.name}" has unsafe value`,
      };
    }
  }

  // 2. Reject explicit binary paths (`/tmp/git`, `./ls`) and reserved shell keywords
  const { base, hasExplicitPath } = normalizeCommandBasename(segment.command);
  const destructive = isSegmentDestructive(segment);

  if (RESERVED_SHELL_KEYWORDS.has(base)) {
    return {
      ok: false,
      code: destructive ? 'destructive_command' : 'command_not_allowlisted',
      reason: `Shell keyword or wrapper "${base}" is denied in read-only policy`,
      destructive,
    };
  }

  if (hasExplicitPath) {
    return {
      ok: false,
      code: destructive ? 'destructive_command' : 'command_not_allowlisted',
      reason: `Explicit command path "${segment.command}" fails closed in read-only policy`,
      destructive,
    };
  }

  const policy = SAFE_READONLY_COMMAND_FLAGS[base];
  if (!policy) {
    return {
      ok: false,
      code: destructive ? 'destructive_command' : 'command_not_allowlisted',
      reason: destructive
        ? `Destructive command "${base}" is denied in read-only policy`
        : `Command "${base}" is not in read-only allowlist`,
      destructive,
    };
  }

  // 3. Multi-verb commands (`git`, `docker`, `kubectl`)
  if (policy.subcommands) {
    const globalBool = new Set(policy.globalBooleanFlags ?? []);
    const globalVal = new Set(policy.globalValueFlags ?? []);
    const globalDenied = new Set(policy.globalDeniedFlags ?? []);

    let i = 0;
    while (i < segment.args.length && segment.args[i].startsWith('-')) {
      const tok = segment.args[i];
      const eqIdx = tok.indexOf('=');
      const flagName = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;

      if (globalDenied.has(flagName)) {
        return {
          ok: false,
          code: 'disallowed_flag',
          reason: `${base}: global flag "${flagName}" is denied in read-only policy`,
          destructive,
        };
      }
      if (eqIdx >= 0) {
        if (globalVal.has(flagName)) {
          i += 1;
          continue;
        }
        return {
          ok: false,
          code: 'disallowed_flag',
          reason: `${base}: global flag "${flagName}" is not in read-only allowlist`,
          destructive,
        };
      }
      if (globalBool.has(flagName)) {
        i += 1;
        continue;
      }
      if (globalVal.has(flagName)) {
        if (i + 1 >= segment.args.length) {
          return {
            ok: false,
            code: 'missing_flag_value',
            reason: `${base}: global flag "${flagName}" requires a value`,
            destructive,
          };
        }
        i += 2;
        continue;
      }
      return {
        ok: false,
        code: 'disallowed_flag',
        reason: `${base}: global flag "${flagName}" is not in read-only allowlist`,
        destructive,
      };
    }

    if (i >= segment.args.length) {
      return {
        ok: false,
        code: 'subcommand_required',
        reason: `${base}: requires an allowlisted read-only subcommand`,
        destructive,
      };
    }

    const subcommand = segment.args[i];
    const subPolicy = policy.subcommands[subcommand];
    if (!subPolicy) {
      return {
        ok: false,
        code: destructive ? 'destructive_command' : 'subcommand_not_allowlisted',
        reason: `${base} subcommand "${subcommand}" is not in read-only allowlist`,
        destructive,
      };
    }

    const subArgs = segment.args.slice(i + 1);
    const subCheck = validateFlagsAgainstPolicy(`${base} ${subcommand}`, subArgs, subPolicy);
    if (!subCheck.ok) {
      return { ...subCheck, destructive: subCheck.destructive || destructive };
    }
    return { ok: true };
  }

  // 4. Single-verb commands
  const argCheck = validateFlagsAgainstPolicy(base, segment.args, policy);
  if (!argCheck.ok) {
    return { ...argCheck, destructive: argCheck.destructive || destructive };
  }
  return { ok: true };
}

/**
 * Evaluates a raw shell command string under fail-closed AST read-only policy.
 * Returns `readOnly: true` ONLY when every parsed command in the AST passes all
 * syntax, env-override, command, subcommand, flag, and argument validators.
 */
export function evaluateShellCommandPolicy(command: string): ShellPolicyEvaluation {
  const parsed = parseShellCommandAst(command);
  if (!parsed.ok) {
    return {
      readOnly: false,
      destructive: false,
      code: parsed.code,
      reason: parsed.reason,
      commands: [],
      operators: [],
    };
  }

  const anyDestructive = parsed.commands.some((seg) => isSegmentDestructive(seg));

  for (const segment of parsed.commands) {
    const res = evaluateSimpleCommand(segment);
    if (!res.ok) {
      return {
        readOnly: false,
        destructive: Boolean(res.destructive || anyDestructive),
        code: res.code,
        reason: res.reason,
        commands: parsed.commands,
        operators: parsed.operators,
      };
    }
  }

  return {
    readOnly: true,
    destructive: false,
    code: 'readonly_allowed',
    reason: 'All parsed shell commands satisfy read-only AST allowlist',
    commands: parsed.commands,
    operators: parsed.operators,
  };
}

// ---------------------------------------------------------------------------
// Pure Persistent CWD Sentinel Helper (zero Node/Electron imports)
// ---------------------------------------------------------------------------

interface CanonicalAbsolutePath {
  kind: 'posix' | 'win32';
  drive: string; // '' for posix, uppercase drive letter (e.g. 'C') for win32
  normalized: string; // e.g. '/workspace/sub' or 'C:/workspace/sub'
  comparable: string; // case-folded for win32, exact for posix
  isRootOnly: boolean;
}

/**
 * Canonicalizes an absolute path in pure JS without `node:path`.
 * Returns `null` if relative, UNC, empty, or containing control characters.
 * When `rejectDotSegments` is true (used for `pwd -P` output), any `.` or `..`
 * segment immediately fails closed.
 */
function canonicalizeAbsolutePath(
  rawPath: string,
  options: { rejectDotSegments: boolean },
): CanonicalAbsolutePath | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return null;
  if (ANY_CONTROL_CHAR_RE.test(rawPath)) return null;

  const winMatch = WINDOWS_DRIVE_RE.exec(rawPath);
  if (winMatch) {
    const drive = winMatch[1].toUpperCase();
    const rest = rawPath.slice(3).replace(/\\/g, '/');
    const rawSegments = rest.split('/');
    const stack: string[] = [];
    for (const seg of rawSegments) {
      if (seg === '') continue;
      if (seg === '.' || seg === '..') {
        if (options.rejectDotSegments) return null;
        if (seg === '..') {
          if (stack.length > 0) stack.pop();
        }
        continue;
      }
      stack.push(seg);
    }
    const normalized = `${drive}:/${stack.join('/')}`;
    return {
      kind: 'win32',
      drive,
      normalized,
      comparable: normalized.toLowerCase(),
      isRootOnly: stack.length === 0,
    };
  }

  // Reject UNC paths (`//server/share` or `\\server\share`) and relative paths
  if (rawPath.startsWith('//') || rawPath.startsWith('\\\\') || !rawPath.startsWith('/')) {
    return null;
  }

  const rawSegments = rawPath.slice(1).split('/');
  const stack: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '') continue;
    if (seg === '.' || seg === '..') {
      if (options.rejectDotSegments) return null;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      }
      continue;
    }
    stack.push(seg);
  }

  const normalized = stack.length === 0 ? '/' : `/${stack.join('/')}`;
  return {
    kind: 'posix',
    drive: '',
    normalized,
    comparable: normalized,
    isRootOnly: stack.length === 0,
  };
}

/**
 * Pure containment check verifying `candidatePath` is strictly equal to or a
 * child directory of `workspaceRoot`. Rejects relative paths, dot traversal
 * in `candidatePath`, sibling prefix traps (`/ws-evil` vs `/ws`), drive
 * mismatches, and bare filesystem roots.
 */
export function isPathWithinWorkspaceRoot(
  candidatePath: string,
  workspaceRoot: string,
): boolean {
  const root = canonicalizeAbsolutePath(workspaceRoot, { rejectDotSegments: false });
  if (!root || root.isRootOnly) return false;

  const candidate = canonicalizeAbsolutePath(candidatePath, { rejectDotSegments: true });
  if (!candidate) return false;

  if (candidate.kind !== root.kind || candidate.drive !== root.drive) return false;

  if (candidate.comparable === root.comparable) return true;
  return candidate.comparable.startsWith(`${root.comparable}/`);
}

export interface WrapPwdSentinelOptions {
  /** Optional custom sentinel marker prefix (must be non-empty safe token without quotes/newlines). */
  sentinelPrefix?: string;
}

const SAFE_SENTINEL_PREFIX_RE = /^[A-Za-z0-9_.:-]+$/;

function resolveSentinelPrefix(custom?: string): string {
  const prefix = custom ?? PWD_SENTINEL_PREFIX;
  if (
    typeof prefix !== 'string' ||
    prefix.length < 4 ||
    prefix.length > 96 ||
    !SAFE_SENTINEL_PREFIX_RE.test(prefix)
  ) {
    throw new Error('Invalid persistent CWD sentinel prefix');
  }
  return prefix;
}

/**
 * Wraps a POSIX shell command so it executes in the CURRENT shell (preserving
 * `cd` state in persistent shells), captures the original exit status, emits a
 * newline-delimited sentinel with physical `pwd -P`, and restores `$?` via
 * `(exit $__acf_ec)` without terminating a persistent shell session.
 */
export function wrapCommandWithPwdSentinel(
  command: string,
  options?: WrapPwdSentinelOptions,
): string {
  if (typeof command !== 'string' || command.trim() === '') {
    throw new Error('Cannot wrap an empty shell command with PWD sentinel');
  }
  if (command.includes('\u0000')) {
    throw new Error('Cannot wrap a shell command containing NUL bytes');
  }
  const prefix = resolveSentinelPrefix(options?.sentinelPrefix);
  // Newline before `}` safely terminates any trailing `# comment` inside `command`.
  return `{ ${command}\n}; __acf_ec=$?; printf '\\n${prefix}%s\\n' "$(pwd -P)"; (exit $__acf_ec)`;
}

export type VerifiedCwdFailureReason =
  | 'missing_sentinel'
  | 'invalid_workspace_root'
  | 'invalid_cwd_path'
  | 'outside_workspace';

export interface VerifiedCwdResult {
  ok: boolean;
  /** Canonical physical CWD strictly inside `workspaceRoot`, or `null` when rejected. */
  cwd: string | null;
  /** Stdout with the trailing sentinel line removed. */
  cleanedStdout: string;
  /** True when a sentinel path was captured but escaped or attempted to escape `workspaceRoot`. */
  escaped: boolean;
  reason?: VerifiedCwdFailureReason;
}

export interface ExtractVerifiedCwdOptions {
  sentinelPrefix?: string;
}

/**
 * Extracts the trailing `pwd -P` sentinel emitted by `wrapCommandWithPwdSentinel`
 * and strictly verifies that the resolved directory stays inside `workspaceRoot`.
 * Fails closed (`ok: false`, `cwd: null`) if the sentinel is missing, malformed,
 * contains traversal segments, or escapes `workspaceRoot`.
 */
export function extractVerifiedCwdFromOutput(
  stdout: string,
  workspaceRoot: string,
  options?: ExtractVerifiedCwdOptions,
): VerifiedCwdResult {
  const safeStdout = typeof stdout === 'string' ? stdout : '';
  const prefix = resolveSentinelPrefix(options?.sentinelPrefix);

  // Split preserving CRLF awareness while inspecting lines from bottom up.
  const lines = safeStdout.split('\n');
  let sentinelLineIdx = -1;
  let capturedRaw = '';

  for (let idx = lines.length - 1; idx >= 0; idx -= 1) {
    const lineNoCr = lines[idx].endsWith('\r') ? lines[idx].slice(0, -1) : lines[idx];
    if (lineNoCr.startsWith(prefix)) {
      sentinelLineIdx = idx;
      capturedRaw = lineNoCr.slice(prefix.length);
      break;
    }
  }

  if (sentinelLineIdx === -1) {
    return {
      ok: false,
      cwd: null,
      cleanedStdout: safeStdout,
      escaped: false,
      reason: 'missing_sentinel',
    };
  }

  // Reconstruct stdout without the injected sentinel line (and clean trailing empty line
  // added by `\n` after sentinel, plus leading `\n` from printf if blank).
  const before = lines.slice(0, sentinelLineIdx);
  const after = lines.slice(sentinelLineIdx + 1);
  if (after.length === 1 && after[0] === '') {
    after.pop();
  }
  if (before.length > 0 && before[before.length - 1] === '' && after.length === 0) {
    before.pop();
  }
  const cleanedStdout = [...before, ...after].join('\n');

  const root = canonicalizeAbsolutePath(workspaceRoot, { rejectDotSegments: false });
  if (!root || root.isRootOnly) {
    return {
      ok: false,
      cwd: null,
      cleanedStdout,
      escaped: false,
      reason: 'invalid_workspace_root',
    };
  }

  const captured = canonicalizeAbsolutePath(capturedRaw, { rejectDotSegments: true });
  if (!captured) {
    return {
      ok: false,
      cwd: null,
      cleanedStdout,
      escaped: true,
      reason: 'invalid_cwd_path',
    };
  }

  if (!isPathWithinWorkspaceRoot(captured.normalized, root.normalized)) {
    return {
      ok: false,
      cwd: null,
      cleanedStdout,
      escaped: true,
      reason: 'outside_workspace',
    };
  }

  return {
    ok: true,
    cwd: captured.normalized,
    cleanedStdout,
    escaped: false,
  };
}
