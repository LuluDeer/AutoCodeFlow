/**
 * `acf completion <shell>` — Dynamic shell completion generator for zsh, bash, and fish.
 *
 * Introspects the live Commander command tree (all top-level commands, nested
 * subcommands, and options) so completion scripts never drift from the CLI surface.
 */
import { Command, type Option } from 'commander';
import chalk from 'chalk';
import { emitErrorJson } from '../ui.js';

export const SUPPORTED_SHELLS = ['zsh', 'bash', 'fish'] as const;
export type SupportedShell = (typeof SUPPORTED_SHELLS)[number];

export interface IntrospectedOption {
  short?: string;
  long?: string;
  description: string;
  takesArg: boolean;
}

export interface IntrospectedCommand {
  name: string;
  path: string[];
  description: string;
  options: IntrospectedOption[];
  subcommands: IntrospectedCommand[];
}

export interface InstallHintInfo {
  shell: SupportedShell;
  configFile: string;
  installHint: string;
}

const INSTALL_HINTS: Record<SupportedShell, InstallHintInfo> = {
  zsh: {
    shell: 'zsh',
    configFile: '~/.zshrc',
    installHint: 'eval "$(acf completion zsh)"',
  },
  bash: {
    shell: 'bash',
    configFile: '~/.bashrc',
    installHint: 'eval "$(acf completion bash)"',
  },
  fish: {
    shell: 'fish',
    configFile: '~/.config/fish/config.fish',
    installHint: 'acf completion fish | source',
  },
};

export function isSupportedShell(raw: string): raw is SupportedShell {
  return (SUPPORTED_SHELLS as readonly string[]).includes(raw);
}

export function getInstallHint(shell: SupportedShell): InstallHintInfo {
  return INSTALL_HINTS[shell];
}

function cleanDescription(text: string | undefined): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isHiddenCommand(cmd: Command): boolean {
  return Boolean((cmd as unknown as { _hidden?: boolean })._hidden);
}

function mapOption(opt: Option): IntrospectedOption {
  return {
    short: opt.short,
    long: opt.long,
    description: cleanDescription(opt.description),
    // Only flags with a *required* value consume the next token; optional-arg
    // flags (such as legacy `--json [body]`) must not swallow subcommand words.
    takesArg: Boolean(opt.required),
  };
}

/**
 * Dynamically introspect a live Commander `Command` tree into a plain,
 * serializable structure suitable for shell completion generation.
 */
export function introspectCommandTree(
  cmd: Command,
  parentPath: string[] = [],
): IntrospectedCommand {
  const isRoot = parentPath.length === 0 && !cmd.parent;
  const path = isRoot ? [] : [...parentPath, cmd.name()];

  const options: IntrospectedOption[] = [];
  const seenFlags = new Set<string>();

  for (const opt of cmd.options) {
    if (opt.hidden) continue;
    const mapped = mapOption(opt);
    const key = `${mapped.short ?? ''}|${mapped.long ?? ''}`;
    if (seenFlags.has(key)) continue;
    seenFlags.add(key);
    options.push(mapped);
  }

  // Always expose help flag for completion; root also handles --version/-V via unknownOption.
  if (!options.some((o) => o.long === '--help')) {
    options.push({
      short: '-h',
      long: '--help',
      description: 'Display help for command',
      takesArg: false,
    });
  }
  if (isRoot && !options.some((o) => o.long === '--version')) {
    options.push({
      short: '-V',
      long: '--version',
      description: 'Output the version number',
      takesArg: false,
    });
  }

  const subcommands = cmd.commands
    .filter((sub) => sub.name() !== 'help' && !isHiddenCommand(sub))
    .map((sub) => introspectCommandTree(sub, path));

  return {
    name: cmd.name(),
    path,
    description: cleanDescription(cmd.description()),
    options,
    subcommands,
  };
}

function flattenCommands(node: IntrospectedCommand): IntrospectedCommand[] {
  const out: IntrospectedCommand[] = [node];
  for (const sub of node.subcommands) {
    out.push(...flattenCommands(sub));
  }
  return out;
}

/**
 * Collect flags declared on non-leaf (root or group) commands that require a
 * value argument. Only these flags can appear before a subcommand name and
 * must cause the path walker to skip their following argument token.
 */
function collectValueFlags(nodes: IntrospectedCommand[]): string[] {
  const flags = new Set<string>();
  for (const node of nodes) {
    if (node.subcommands.length === 0) continue;
    for (const opt of node.options) {
      if (!opt.takesArg) continue;
      if (opt.short) flags.add(opt.short);
      if (opt.long) flags.add(opt.long);
    }
  }
  return [...flags].sort();
}

function escapeZshDesc(text: string): string {
  return cleanDescription(text)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "'\\''")
    .replace(/:/g, '\\:');
}

function escapeFishSingle(text: string): string {
  return cleanDescription(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function flagTokensOf(options: IntrospectedOption[]): string[] {
  const tokens: string[] = [];
  for (const opt of options) {
    if (opt.long) tokens.push(opt.long);
    if (opt.short) tokens.push(opt.short);
  }
  return tokens;
}

/**
 * Generate a ready-to-source Zsh completion script from the introspected command tree.
 */
export function generateZshCompletion(tree: IntrospectedCommand): string {
  const cli = tree.name || 'acf';
  const nodes = flattenCommands(tree);
  const valueFlags = collectValueFlags(nodes);
  const valueFlagPattern = valueFlags.length > 0 ? valueFlags.join('|') : '__none__';

  const transitionLines: string[] = [];
  for (const node of nodes) {
    const parentKey = node.path.join(' ');
    for (const sub of node.subcommands) {
      const nextPath = sub.path.join(' ');
      transitionLines.push(`        '${parentKey}:${sub.name}') cmd_path='${nextPath}' ;;`);
    }
  }

  const dispatchBlocks: string[] = [];
  for (const node of nodes) {
    const key = node.path.join(' ');
    const subEntries = node.subcommands.map(
      (sub) => `'${sub.name}:${escapeZshDesc(sub.description || sub.name)}'`,
    );
    const optEntries: string[] = [];
    for (const opt of node.options) {
      const desc = escapeZshDesc(opt.description || opt.long || opt.short || '');
      if (opt.long) optEntries.push(`'${opt.long}:${desc}'`);
      if (opt.short) optEntries.push(`'${opt.short}:${desc}'`);
    }

    const body: string[] = [];
    if (key === 'completion') {
      body.push(`      if [[ "$cur" == -* ]]; then`);
      body.push(`        opts=(${optEntries.join(' ')})`);
      body.push(`        _describe 'options' opts`);
      body.push(`      else`);
      body.push(
        `        cmds=('zsh:Generate Zsh completion script' 'bash:Generate Bash completion script' 'fish:Generate Fish completion script')`,
      );
      body.push(`        _describe 'shells' cmds`);
      body.push(`      fi`);
    } else if (subEntries.length > 0) {
      body.push(`      if [[ "$cur" == -* ]]; then`);
      body.push(`        opts=(${optEntries.join(' ')})`);
      body.push(`        _describe 'options' opts`);
      body.push(`      else`);
      body.push(`        cmds=(${subEntries.join(' ')})`);
      body.push(`        _describe 'commands' cmds`);
      body.push(`      fi`);
    } else {
      body.push(`      opts=(${optEntries.join(' ')})`);
      body.push(`      _describe 'options' opts`);
    }

    dispatchBlocks.push(`    '${key}')\n${body.join('\n')}\n      ;;`);
  }

  return [
    `#compdef ${cli}`,
    `# AutoCodeFlow CLI (${cli}) Zsh completion — generated dynamically from the live command tree.`,
    `# Install: ${INSTALL_HINTS.zsh.installHint}`,
    ``,
    `_${cli}() {`,
    `  local cur="\${words[CURRENT]:-}"`,
    `  local cmd_path=""`,
    `  local skip_next=0`,
    `  local i w`,
    `  local -a cmds opts`,
    ``,
    `  for (( i = 2; i < CURRENT; i++ )); do`,
    `    w="\${words[i]}"`,
    `    if (( skip_next )); then`,
    `      skip_next=0`,
    `      continue`,
    `    fi`,
    `    case "$w" in`,
    `      ${valueFlagPattern})`,
    `        skip_next=1`,
    `        continue`,
    `        ;;`,
    `      -*)`,
    `        continue`,
    `        ;;`,
    `    esac`,
    `    case "\${cmd_path}:\${w}" in`,
    ...transitionLines,
    `      *)`,
    `        break`,
    `        ;;`,
    `    esac`,
    `  done`,
    ``,
    `  case "$cmd_path" in`,
    ...dispatchBlocks,
    `  esac`,
    `}`,
    ``,
    `if [ "\${funcstack[1]:-}" = "_${cli}" ]; then`,
    `  _${cli} "$@"`,
    `else`,
    `  compdef _${cli} ${cli} 2>/dev/null || true`,
    `fi`,
    ``,
  ].join('\n');
}

/**
 * Generate a ready-to-source Bash completion script from the introspected command tree.
 */
export function generateBashCompletion(tree: IntrospectedCommand): string {
  const cli = tree.name || 'acf';
  const nodes = flattenCommands(tree);
  const valueFlags = collectValueFlags(nodes);
  const valueFlagPattern = valueFlags.length > 0 ? valueFlags.join('|') : '__none__';

  const transitionLines: string[] = [];
  for (const node of nodes) {
    const parentKey = node.path.join(' ');
    for (const sub of node.subcommands) {
      const nextPath = sub.path.join(' ');
      transitionLines.push(`        "${parentKey}:${sub.name}") cmd_path="${nextPath}" ;;`);
    }
  }

  const dispatchBlocks: string[] = [];
  for (const node of nodes) {
    const key = node.path.join(' ');
    const subNames = node.subcommands.map((s) => s.name).join(' ');
    const flags = flagTokensOf(node.options).join(' ');
    const positionals = key === 'completion' ? SUPPORTED_SHELLS.join(' ') : '';
    dispatchBlocks.push(
      [
        `    "${key}")`,
        `      subcmds="${subNames}"`,
        `      flags="${flags}"`,
        ...(positionals ? [`      positionals="${positionals}"`] : []),
        `      ;;`,
      ].join('\n'),
    );
  }

  return [
    `# AutoCodeFlow CLI (${cli}) Bash completion — generated dynamically from the live command tree.`,
    `# Install: ${INSTALL_HINTS.bash.installHint}`,
    ``,
    `_${cli}_completions() {`,
    `  local cur="\${COMP_WORDS[COMP_CWORD]}"`,
    `  local cmd_path=""`,
    `  local skip_next=0`,
    `  local i w`,
    `  local subcmds=""`,
    `  local flags=""`,
    `  local positionals=""`,
    ``,
    `  for (( i = 1; i < COMP_CWORD; i++ )); do`,
    `    w="\${COMP_WORDS[i]}"`,
    `    if (( skip_next )); then`,
    `      skip_next=0`,
    `      continue`,
    `    fi`,
    `    case "$w" in`,
    `      ${valueFlagPattern})`,
    `        skip_next=1`,
    `        continue`,
    `        ;;`,
    `      -*)`,
    `        continue`,
    `        ;;`,
    `    esac`,
    `    case "\${cmd_path}:\${w}" in`,
    ...transitionLines,
    `      *)`,
    `        break`,
    `        ;;`,
    `    esac`,
    `  done`,
    ``,
    `  case "$cmd_path" in`,
    ...dispatchBlocks,
    `  esac`,
    ``,
    `  if [[ "$cur" == -* ]]; then`,
    `    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )`,
    `  elif [[ -n "$subcmds" ]]; then`,
    `    COMPREPLY=( $(compgen -W "$subcmds" -- "$cur") )`,
    `  elif [[ -n "$positionals" ]]; then`,
    `    COMPREPLY=( $(compgen -W "$positionals" -- "$cur") )`,
    `  else`,
    `    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )`,
    `  fi`,
    `}`,
    ``,
    `complete -o default -F _${cli}_completions ${cli}`,
    ``,
  ].join('\n');
}

/**
 * Generate a ready-to-source Fish completion script from the introspected command tree.
 */
export function generateFishCompletion(tree: IntrospectedCommand): string {
  const cli = tree.name || 'acf';
  const nodes = flattenCommands(tree);
  const valueFlags = collectValueFlags(nodes);
  const valueFlagsList = valueFlags.map((f) => `'${escapeFishSingle(f)}'`).join(' ');

  const lines: string[] = [
    `# AutoCodeFlow CLI (${cli}) Fish completion — generated dynamically from the live command tree.`,
    `# Install: ${INSTALL_HINTS.fish.installHint}`,
    ``,
    `complete -c ${cli} -e`,
    ``,
    `function __${cli}_using_command`,
    `  set -l tokens (commandline -opc)`,
    `  set -e tokens[1]`,
    `  set -l value_flags ${valueFlagsList}`,
    `  set -l path`,
    `  set -l skip_next 0`,
    `  for tok in $tokens`,
    `    if test $skip_next -eq 1`,
    `      set skip_next 0`,
    `      continue`,
    `    end`,
    `    if contains -- "$tok" $value_flags`,
    `      set skip_next 1`,
    `      continue`,
    `    end`,
    `    if string match -qr '^-' -- "$tok"`,
    `      continue`,
    `    end`,
    `    set -a path "$tok"`,
    `  end`,
    `  if test (count $argv) -eq 0`,
    `    test (count $path) -eq 0`,
    `    return $status`,
    `  end`,
    `  if test (count $path) -ne (count $argv)`,
    `    return 1`,
    `  end`,
    `  for i in (seq (count $argv))`,
    `    if test "$path[$i]" != "$argv[$i]"`,
    `      return 1`,
    `    end`,
    `  end`,
    `  return 0`,
    `end`,
    ``,
  ];

  for (const node of nodes) {
    const condArgs = node.path.length > 0 ? ` ${node.path.join(' ')}` : '';
    const cond = `__${cli}_using_command${condArgs}`;

    for (const sub of node.subcommands) {
      const desc = escapeFishSingle(sub.description || sub.name);
      lines.push(
        `complete -c ${cli} -f -n '${cond}' -a '${sub.name}' -d '${desc}'`,
      );
    }

    if (node.path.length === 1 && node.path[0] === 'completion') {
      lines.push(
        `complete -c ${cli} -f -n '${cond}' -a 'zsh' -d 'Generate Zsh completion script'`,
      );
      lines.push(
        `complete -c ${cli} -f -n '${cond}' -a 'bash' -d 'Generate Bash completion script'`,
      );
      lines.push(
        `complete -c ${cli} -f -n '${cond}' -a 'fish' -d 'Generate Fish completion script'`,
      );
    }

    for (const opt of node.options) {
      const parts = [`complete -c ${cli} -n '${cond}'`];
      if (opt.short) {
        parts.push(`-s '${opt.short.replace(/^-/, '')}'`);
      }
      if (opt.long) {
        parts.push(`-l '${opt.long.replace(/^--/, '')}'`);
      }
      if (opt.takesArg) {
        parts.push('-r');
      }
      const desc = escapeFishSingle(opt.description || opt.long || opt.short || '');
      if (desc) {
        parts.push(`-d '${desc}'`);
      }
      lines.push(parts.join(' '));
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function generateCompletionScript(
  shell: SupportedShell,
  root: Command,
): { script: string; commandCount: number; optionCount: number } {
  const tree = introspectCommandTree(root);
  const nodes = flattenCommands(tree);
  const commandCount = Math.max(0, nodes.length - 1);
  const optionCount = nodes.reduce((acc, n) => acc + n.options.length, 0);

  let script: string;
  if (shell === 'zsh') {
    script = generateZshCompletion(tree);
  } else if (shell === 'bash') {
    script = generateBashCompletion(tree);
  } else {
    script = generateFishCompletion(tree);
  }

  return { script, commandCount, optionCount };
}

function walkToRoot(cmd: Command): Command {
  let cur: Command = cmd;
  while (cur.parent) cur = cur.parent;
  return cur;
}

export function completionCommand(resolveRoot?: () => Command): Command {
  const cmd = new Command('completion')
    .description('Generate dynamic shell completion script (zsh | bash | fish)')
    .argument('<shell>', 'Target shell: zsh | bash | fish')
    .option('--install-hint', 'Print the one-liner to enable completions in your shell rc file')
    .option('--json', 'Emit structured JSON instead of raw script text')
    .action(
      (
        rawShell: string,
        opts: { installHint?: boolean; json?: boolean },
        actionCmd: Command,
      ) => {
        const normalized = String(rawShell ?? '').trim().toLowerCase();
        if (!isSupportedShell(normalized)) {
          const message =
            `Unsupported shell "${rawShell}". Supported shells: ${SUPPORTED_SHELLS.join(', ')}.`;
          if (opts.json) {
            emitErrorJson(
              'Unsupported shell',
              Object.assign(new Error(message), { errorCode: 'CLI_UNSUPPORTED_SHELL' }),
              { exitCode: 1 },
            );
          } else {
            process.stderr.write(chalk.red(`Error: ${message}\n`));
          }
          process.exitCode = 1;
          return;
        }

        const hintInfo = getInstallHint(normalized);
        if (opts.installHint) {
          if (opts.json) {
            process.stdout.write(JSON.stringify(hintInfo) + '\n');
            return;
          }
          process.stdout.write(
            `# Add this line to ${hintInfo.configFile}:\n${hintInfo.installHint}\n`,
          );
          return;
        }

        const root = resolveRoot ? resolveRoot() : walkToRoot(actionCmd);
        const { script, commandCount, optionCount } = generateCompletionScript(normalized, root);
        if (opts.json) {
          process.stdout.write(
            JSON.stringify({
              shell: normalized,
              configFile: hintInfo.configFile,
              installHint: hintInfo.installHint,
              commandCount,
              optionCount,
              script,
            }) + '\n',
          );
          return;
        }
        process.stdout.write(script);
      },
    );

  return cmd;
}
