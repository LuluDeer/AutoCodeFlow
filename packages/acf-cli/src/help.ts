/**
 * 集中式 help 体系：全 CLI 的命令示例表。
 *
 * 为什么集中：commander 15 已提供层级 help（用途一行 = description、参数表 =
 * usage/options、逐级 --help），这部分直接收编、不重造。缺的只有「每个命令
 * 至少一个示例」——若散在各命令文件里用 addHelpText 拼接，永远查不齐、也没法
 * 守卫。这里用一张以命令路径为键的表（'task list' → 示例行数组），由
 * `applyExamples` 在 index.ts 的命令分发处统一走树注入，src/__tests__/
 * ux-uniform.test.ts 再用真实命令树断言「每个叶子命令都有 Examples 块」——
 * 新增命令忘写示例会直接红。
 *
 * 键约定：空串 = 顶层 acf；其余为 'login'、'task list' 这样的空格分隔路径。
 */
import type { Command } from 'commander';

export const EXAMPLES: Record<string, string[]> = {
  '': [
    'acf login',
    'acf task trigger <taskId> --wait',
    'acf exec tail <execId>',
  ],
  whoami: [
    'acf whoami   # preflight: role + API URL behind the current credential',
    'acf whoami --json',
  ],
  logout: [
    'acf logout   # revoke server-side + clear the local credential file',
  ],
  login: [
    'acf login',
    'acf login --url https://acf.example.com --user admin',
    'ACF_PASSWORD=... acf login --user admin   # CI: password via env, not argv',
    'acf login --user admin --code 123456   # TOTP-enabled account (second factor)',
  ],
  'task list': [
    'acf task list --status active --page 1',
    'acf task list --json',
    'acf task list --search nightly   # matches name OR description (q param)',
  ],
  'task get': ['acf task get <taskId>', 'acf task get <taskId> --json'],
  'task trigger': [
    'acf task trigger <taskId> --wait --wait-timeout 900',
    'acf task trigger <taskId> --params \'{"KEY":"value"}\'   # per-run param overrides (replaces task defaults)',
  ],
  'task executions': [
    'acf task executions <taskId> -n 5',
    'acf task executions <taskId> --json',
  ],
  'task logs': [
    'acf task logs <execId> --tail 100',
    'acf task logs <execId> --from-line 200 -n 100',
  ],
  'task analyze': ['acf task analyze <taskId> <execId>'],
  'task suggest-schedule': ['acf task suggest-schedule <taskId>'],
  'task stats': ['acf task stats <taskId> --json'],
  'task versions': ['acf task versions <taskId> --json'],
  'task rollback': [
    'acf task rollback <taskId> --version <versionId>   # versionId from: acf task versions <taskId>',
  ],
  'task compare': ['acf task compare <taskId> <versionId1> <versionId2>'],
  'task create': [
    'acf task create --file task.json   # required: name, triggerType (runtime is optional server-side)',
    "acf task create --body '{\"name\":\"nightly\",\"runtime\":\"node\",\"triggerType\":\"cron\",\"cronExpression\":\"0 2 * * *\"}'   # note: there is NO `version` field on the task body — use `currentVersion` if you need one",
    "acf task create --body '{\"name\":\"sync\",\"runtime\":\"python\",\"triggerType\":\"cron\",\"cronExpression\":\"0 8 * * *\",\"params\":{\"REPLACE_EXISTING\":true,\"retries\":3,\"target\":\"nightly\"}}'   # params inject as AUTOFLOW_<KEY> env vars: strings bare ('nightly', no quotes), numbers/booleans/containers as JSON ('3','true','[\"a\",1]'); read AUTOFLOW_PARAMS_JSON for exact types",
  ],
  'task update': ['acf task update <taskId> --file patch.json'],
  'task delete': ['acf task delete <taskId> -y'],
  'task pause': ['acf task pause <taskId>'],
  'task resume': ['acf task resume <taskId>'],
  'task export': [
    'acf task export <taskId>',
    'acf task export <taskId> -o task.json   # payload is accepted verbatim by: acf task import task.json',
  ],
  'task import': [
    'acf task import task.json',
    'cat task.json | acf task import -   # "-" reads stdin; the new task starts paused',
  ],
  'task batch': [
    'acf task batch trigger --ids id1,id2,id3',
    'acf task batch pause <id1> <id2>',
  ],
  'task kill': ['acf task kill <taskId> <execId>'],
  'task webhook': [
    'acf task webhook enable <taskId>   # prints the webhook URL + secret ONCE',
    'acf task webhook rotate <taskId>   # old secret dies immediately, new one printed once',
    'acf task webhook status <taskId>   # url + enabled, without touching the secret',
    'acf task webhook disable <taskId>',
  ],
  'task glue': [
    'acf task glue <taskId> -f glue.js   # language inferred from the extension (.js → javascript)',
    'cat glue.py | acf task glue <taskId> --stdin --language python',
  ],
  'task lint': [
    'acf task lint glue.js',
    'acf task lint script.py --language python',
  ],
  'app list': ['acf app list', 'acf app list --json'],
  'app get': ['acf app get <appId> --json'],
  'app create': [
    'acf app create --body \'{"name":"my-app","version":"1.0.0","runtime":"python"}\'   # required: name, version, runtime',
  ],
  'app update': [
    'acf app update <appId> --body \'{"version":"2.0.0"}\'   # renaming is not supported by the backend',
  ],
  'app delete': ['acf app delete <appId> -y'],
  'app analyze': ['acf app analyze <appId>'],
  'app releases': [
    'acf app releases <appId>   # DEP-01 unified view: version × latest deployment (modern; `app versions` is the legacy alias)',
    'acf app releases <appId> -n 200 --json',
  ],
  'app deploy': [
    "acf app deploy <appId> -m scheduled   # deploy-only — middleware/cron triggers it later (default; entry script does NOT start at deploy)",
    "acf app deploy <appId> -m daemon --env '{\"KEY\":\"value\"}'   # resident process — entry script STARTS at deploy, auto-restarts on crash (CLI warns)",
    "acf app deploy <appId> -m deploy-only   # alias of scheduled — self-documenting 'deploy, don't run'",
  ],
  'app deployments': ['acf app deployments <appId> -n 50 --json'],
  'app versions': ['acf app versions <appId> --json'],
  'app upload': [
    'acf app upload ./dist/app.zip --name my-app',
    'acf app upload ./dist/app.zip --name my-app --runtime python --version 1.2.0 --json',
  ],
  'app upgrade-all': [
    'acf app upgrade-all <appId>   # full rolling upgrade (default, no body)',
    'acf app upgrade-all <appId> --strategy canary --percentage 20   # canary first, auto-promote after probe',
  ],
  'app set-current-version': [
    'acf app set-current-version <appId> <versionId>   # R1 §4.2: restore app fields from a released snapshot ONLY — no devices touched (versionId from: acf app releases <appId>)',
  ],
  'app deploy-version': [
    'acf app deploy-version <appId> <versionId>   # R1 §4.2: restore fields, then upgrade ALL running deployments (same as the deprecated rollback)',
    'acf app deploy-version <appId> <versionId> --executors <id1,id2> -y   # targeted dispatch; executors without a dispatchable row are skipped, not errors',
  ],
  'executor list': ['acf executor list', 'acf executor list --json'],
  'executor get': ['acf executor get <executorId> --json'],
  'executor rotate': [
    'acf executor rotate executor-node --reason "quarterly rotation"',
  ],
  'executor offline': ['acf executor offline executor-node'],
  'deploy upgrade': ['acf deploy upgrade <deploymentId>'],
  'deploy stop': [
    'acf deploy stop <deploymentId>',
    'acf deploy stop <deploymentId> -y   # skip confirmation prompt (required in non-interactive / CI use)',
  ],
  'deploy list': [
    'acf deploy list   # same data as: acf app deployments (deployments live under app in the command tree)',
    'acf deploy list <appId> -n 50 --json',
  ],
  'deploy remove': [
    'acf deploy remove <deploymentId> -y   # delete a FINISHED record (failed/stopped only); running/in-flight rows are refused with 409',
  ],
  'audit list': [
    'acf audit list --action task.trigger --start-time 2026-01-01T00:00:00Z',
    'acf audit list --json',
  ],
  'exec tail': ['acf exec tail <execId>', 'acf exec tail <execId> --json'],
  'exec watch': [
    'acf exec watch <executionId>   # poll status & stream new logs until completion',
    'acf exec watch <executionId> --interval 1000 --timeout 300 --json   # CI-friendly NDJSON & exit codes (0/1/124)',
  ],
  'project list': ['acf project list', 'acf project list --json'],
  'project members': ['acf project members <projectId> --json'],
  'sop list': ['acf sop list --status published', 'acf sop list --json'],
  'sop show': ['acf sop show <sopId> --json'],
  'sop validate': [
    'acf sop validate ./daily-report.sop.md   # dry-run schema + security scan (exits 1 when invalid)',
    'acf sop validate ./daily-report.sop.md --slug daily-report --expected-hash <sha256> --json',
  ],
  'sop pull': [
    'acf sop pull daily-report   # writes ./daily-report.sop.md with YAML front-matter + body',
    'acf sop pull daily-report -o ./sops/daily-report.sop.md --json',
  ],
  'agent sessions': [
    'acf agent sessions --status waiting_input',
    'acf agent sessions --json',
  ],
  'employee list': [
    'acf employee list   # my available employees',
    'acf employee list --directory -q sales   # published directory, filtered by name/title',
    'acf employee list --json',
  ],
  'employee chat': [
    'acf employee chat <employeeId> "summarize the daily orders"   # prints the new sessionId',
    'acf employee chat <employeeId> "draft the weekly report" --title "Weekly report" --json',
  ],
  chat: [
    'acf chat <employeeId>   # interactive REPL; omit employeeId on a TTY for the picker',
    'acf chat --session <agentSessionId>   # resume an existing session',
    'acf chat <employeeId> --plan   # enter plan mode on the first session',
  ],
  plan: [
    'acf plan <sessionId>   # show the active plan card (default action)',
    'acf plan <sessionId> enter --goal "Ship the fix"',
    'acf plan <sessionId> approve',
    'acf plan <sessionId> reject',
    'acf plan <sessionId> exit',
  ],
  'employee ask': [
    'acf employee ask <employeeId> "summarize the daily orders" --stream',
    'git diff | acf employee ask <employeeId> --stream   # piped stdin',
    'acf employee ask <employeeId> --session <agentSessionId> "follow up" --stream --json',
    'acf employee ask <employeeId> "review this" --file report.md --plan',
  ],
  'employee sessions': [
    'acf employee sessions <employeeId>',
    'acf employee sessions <employeeId> --json',
  ],
  'employee board': [
    'acf employee board <employeeId>   # work facts (read-only)',
    'acf employee board <employeeId> --json   # full state per row',
  ],
  'employee approvals': [
    'acf employee approvals   # pending tool approvals awaiting a decision',
    'acf employee approvals --limit 20 --json',
  ],
  'employee approve': [
    'acf employee approve <sessionId> <approvalKey>   # ADMIN-only today; default scope: session',
    'acf employee approve <sessionId> <approvalKey> --scope once   # this call only',
  ],
  'employee deny': [
    'acf employee deny <sessionId> <approvalKey>   # ADMIN-only today; server records no rationale',
  ],
  watch: [
    'acf watch   # live mission control: approvals, sessions, executors (↑/↓ a/d r q)',
    'acf watch --interval 2 --employee <employeeId>',
    'acf watch --once --json   # one NDJSON snapshot for scripts',
  ],
  'apikey create': [
    'acf apikey create --name ci-deploy --scope trigger',
    'acf apikey create --name nightly --scope readonly --expires 90   # plaintext is echoed ONCE',
  ],
  'apikey list': ['acf apikey list', 'acf apikey list --json'],
  'apikey revoke': ['acf apikey revoke 3'],
  'approval list': [
    'acf approval list   # pending queue (default)',
    'acf approval list --status rejected --json',
  ],
  'approval approve': [
    'acf approval approve <deploymentId> --note "change window approved"   # second person: approver ≠ requester',
  ],
  'approval reject': ['acf approval reject <deploymentId> --note "wrong version"'],
  'approval cancel': ['acf approval cancel <deploymentId>   # withdraw your own pending request'],
  'approval watch': [
    'acf approval watch   # stream newly arrived pending approvals with risk badges & CLI/Web review hints',
    'acf approval watch --interval 2 --risk high,critical --employee emp-ops-1',
    'acf approval watch --once --json   # single JSON snapshot for scripts & CI alerts',
    'acf approval watch --ndjson   # newline-delimited JSON arrival/resolution stream',
  ],
  'mutex list': [
    'acf mutex list   # the same options the console shows in the app-form dropdown (id + attached app count)',
    'acf mutex list --json',
  ],
  'mutex create': [
    'acf mutex create --name ziniao-browser   # default: 1 concurrent per device (serial on one device)',
    'acf mutex create --name sso-account --scope global   # platform-wide serial (single-sign-on takeover)',
    'acf mutex create --name browser --max-concurrent 2 --description "2 browser slots per device"',
  ],
  'mutex update': [
    'acf mutex update <groupId> --max-concurrent 3',
    'acf mutex update <groupId> --scope global   # tighten immediately; waiting executions are re-dispatched',
  ],
  'mutex delete': [
    'acf mutex delete <groupId>   # refuses (409) while apps are attached — lists how many',
    'acf mutex delete <groupId> --force -y   # attached apps silently lose the constraint',
  ],
  'artifact list': [
    'acf artifact list --execution <execId>',
    'acf artifact list --task <taskId> --ext csv --json',
  ],
  'artifact preview': [
    'acf artifact preview <execId> <name>   # text content is printed inline',
    'acf artifact preview <execId> report.json --json',
  ],
  'artifact download': [
    'acf artifact download <execId> <name>',
    'acf artifact download <execId> <name> -o report.csv',
  ],
  'template list': ['acf template list', 'acf template list --json'],
  'template use': [
    'acf template use <templateId> --name nightly-backup',
    `acf template use <templateId> --name sync --body '{"params":{"KEY":"value"}}'`,
  ],
  presence: [
    'acf presence   # one-screen status of executors, personal nodes, and digital employees',
    'acf presence --json',
  ],
  'agent export': [
    'acf agent export <sessionId> --format md -o incident-report.md',
    'acf agent export <sessionId> --format html -o incident-report.html   # self-contained printable HTML',
    'acf agent export <sessionId> --format json   # raw transcript to stdout',
  ],
  'agent open': [
    'acf agent open <sessionId> --desktop   # print/launch autocodeflow://employee-session/<id>',
    'acf agent open <sessionId> --web --no-launch   # print Web Workbench URL',
    'acf agent open <sessionId> --desktop --json   # structured handoff URLs for scripts',
  ],
  'agent kill-switch status': [
    'acf agent kill-switch status',
    'acf agent kill-switch status --json',
  ],
  'agent kill-switch pause': [
    'acf agent kill-switch pause --reason "P0 incident: halting all agents"   # global emergency brake (ADMIN)',
    'acf agent kill-switch pause --project <projectId> --reason "deploy freeze"',
  ],
  'agent kill-switch resume': [
    'acf agent kill-switch resume   # lift global kill switch (ADMIN)',
    'acf agent kill-switch resume --project <projectId> --reason "incident resolved"',
  ],
  'subscriptions health': [
    'acf subscriptions health   # 24h delivery rates, pending/retrying backlog, dead letters',
    'acf subscriptions health --status failing --json',
    'acf subscriptions health <subscriptionId>   # single subscription + last 10 delivery samples',
  ],
  'subscriptions replay-all': [
    'acf subscriptions replay-all <subscriptionId>   # replay up to 50 recent dead letters',
    'acf subscriptions replay-all <subscriptionId> --json',
  ],
  'snippets list': [
    'acf snippets list   # private + team snippets (pinned first)',
    'acf snippets list --scope team -q deploy --json',
  ],
  'snippets render': [
    'acf snippets render <snippetId> --var env=prod --var service=billing',
    'acf snippets render <snippetId> --var env=staging --json',
  ],
  'mcp probe': [
    'acf mcp probe   # probe all registered MCP servers',
    'acf mcp probe <serverId> --json   # probe a single MCP server',
  ],
  'mcp tools': [
    'acf mcp tools   # list cached tools across MCP servers',
    'acf mcp tools -q invoice --limit 20 --read-only --json',
  ],
  'mcp oauth-status': [
    'acf mcp oauth-status <serverId>   # inspect non-secret OAuth 2.1 posture (ADMIN)',
    'acf mcp oauth-status <serverId> --json',
  ],
  'mcp oauth-start': [
    'acf mcp oauth-start <serverId>   # start OAuth 2.1 + PKCE (S256) authorization flow (ADMIN)',
    'acf mcp oauth-start <serverId> --scopes read,write --json',
  ],
  'mcp oauth-revoke': [
    'acf mcp oauth-revoke <serverId>   # revoke stored OAuth tokens and mark authRequired=true (ADMIN; prompts for confirmation)',
    'acf mcp oauth-revoke <serverId> --yes --json',
  ],
  trigger: [
    'acf trigger <triggerId> "deploy release v1.2" --idempotency-key rel-2026-12-26',
    'cat event.json | acf trigger <triggerId> - --spool   # read payload from stdin; spool locally if offline',
  ],
  'trigger flush': [
    'acf trigger flush   # drain queued offline triggers from ~/.acf/trigger-spool/inbox',
    'acf trigger flush --retry-failed --json',
  ],
  'maintenance list': [
    'acf maintenance list   # list configured enterprise maintenance windows',
    'acf maintenance list --mode freeze_block --enabled --json',
  ],
  'maintenance active': [
    'acf maintenance active   # check if a release freeze or maintenance window is active now',
    'acf maintenance active --project <projectId> --tags prod,billing --json',
  ],
  'maintenance calendar': [
    'acf maintenance calendar --days 14   # 14-day maintenance timeline & scheduled-task collision summary',
    'acf maintenance calendar --days 30 --project <projectId> --json',
  ],
  'delivery summary': [
    'acf delivery summary --hours 24   # outbound delivery health across subscriptions, outbox, IM & A2A',
    'acf delivery summary --hours 72 --json',
  ],
  'delivery failures': [
    'acf delivery failures --source event_subscription --status-code 502',
    'acf delivery failures --hours 24 --json',
  ],
  'delivery endpoints': [
    'acf delivery endpoints --status failing   # per-destination health scorecards',
    'acf delivery endpoints --hours 24 --json',
  ],
  'delivery replay': [
    'acf delivery replay <id1> <id2> --dry-run   # preview dead-letter replay without sending HTTP',
    'acf delivery replay <id1> --reason "downstream recovered" --json',
  ],
  'policy explain': [
    'acf policy explain --tool trigger_task --employee <employeeId>   # trace all 7 governance layers',
    'acf policy explain --command "rm -rf /tmp/x" --path /etc/hosts --host api.github.com --json',
  ],
  'evidence list': [
    'acf evidence list   # list compliance evidence packs (ADMIN)',
    'acf evidence list --scope employee --status sealed --json',
  ],
  'evidence create': [
    'acf evidence create --scope employee --scope-id <employeeUuid> --title "Q4 Audit Pack" --from 2026-10-01T00:00:00Z --to 2026-12-31T23:59:59Z',
    'acf evidence create --scope project --scope-id <projectUuid> --title "Release Handover" --from 2026-12-01T00:00:00Z --to 2026-12-26T23:59:59Z --retention-days 365 --json',
  ],
  'evidence verify': [
    'acf evidence verify <packId>   # recompute canonical SHA-256 and detect tampering (exits 1 on mismatch)',
    'acf evidence verify <packId> --json',
  ],
  doctor: [
    'acf doctor   # zero-cost 7-domain control-plane self-check (exit 0 ok/warn, 1 problem, 4 unreachable)',
    'acf doctor --checks infra,key_pools,encryption',
    'acf doctor --fix --dry-run   # preview idempotent auto-remediation counts without writing',
    'acf doctor --fix --actions expire_stale_im_pairings,clear_stale_resume_markers --ttl-hours 168 --yes',
    'acf doctor bundle --out ./diagnostic-bundle.json   # export consistent-alias redacted diagnostic archive',
    'acf doctor --json',
  ],
  'doctor bundle': [
    'acf doctor bundle --out ./diagnostic-bundle.json   # export, verify bundleSha256 & write redacted archive',
    'acf doctor bundle --checks infra,mcp --limit 50 --out ./diag.json',
    'acf doctor bundle --json   # verify checksum and emit raw archive JSON to stdout',
  ],
  diff: [
    'acf diff -f release-bundle.json   # preview env-promotion diff, risk rating & missing dependencies (ADMIN)',
    'acf diff -f release-bundle.json --target-env prod --json',
  ],
  apply: [
    'acf apply -f release-bundle.json --dry-run   # preview without importing or applying (ADMIN)',
    'acf apply -f release-bundle.json --yes   # preview, import & apply promotion bundle',
    'acf apply --rollback <bundleId> --reason "incident mitigation" --yes   # roll back an applied bundle',
  ],
  'gateway dry-run': [
    'acf gateway dry-run --model balanced --tokens 4000 --max-tokens 1024',
    'acf gateway dry-run --model reasoning --key-id 3 --vision --tools --json   # exits 1 when denied',
  ],
  'orch list': [
    'acf orch list   # list multi-employee orchestration graphs',
    'acf orch list -p 1 -n 20 --json',
  ],
  'orch export': [
    'acf orch export <graphId> -o workflow.json   # GitOps declarative JSON export',
    'acf orch export <graphId> --json',
  ],
  'orch validate': [
    'acf orch validate ./workflow.json   # dry-run DAG + schema validation (exits 1 when invalid)',
    'acf orch validate ./workflow.json --json',
  ],
  'orch status': [
    'acf orch status <runId>   # inspect run state, waitingOn summary, and node runs',
    'acf orch status <runId> --json',
  ],
  briefing: [
    'acf briefing   # 24h enterprise ops briefing dashboard (health score, pass rate, action items)',
    'acf briefing --hours 72 --lang en --json',
    'acf briefing --hours 24 --markdown > handover.md   # pipe clean Markdown directly into a handover file',
  ],
  'exec-diff': [
    'acf exec-diff <baseId> <targetId>   # compare status, duration delta, param diffs, root-cause clues, and log hunks',
    'acf exec-diff --last-success <taskId> <executionId>   # compare against the most recent successful run',
    'acf exec-diff <baseId> <targetId> --max-lines 500 --context 5 --json',
  ],
  arena: [
    'acf arena "Compare Postgres partitioning vs sharding" --models fast,balanced',
    'acf arena "Draft an incident summary" --models fast,balanced,reasoning --temperature 0.3 --max-tokens 1024 --json',
  ],
  'session-share create': [
    'acf session-share create <sessionId> --expires-hours 24 --note "Incident handover"   # prints plaintext token ONCE',
    'acf session-share create <sessionId> --expires-hours 168 --visibility private_link --json',
  ],
  'session-share list': [
    'acf session-share list <sessionId>   # list active/expired/revoked shares (metadata only)',
    'acf session-share list <sessionId> --json',
  ],
  'session-share revoke': [
    'acf session-share revoke <shareId>   # immediately invalidate a share link (idempotent)',
    'acf session-share revoke <shareId> --json',
  ],
  'employee-preflight': [
    'acf employee-preflight <employeeId>   # exit 0 ready/warnings, 10 blocked',
    'acf employee-preflight <employeeId> --version <versionId> --project <projectId> --strict   # CI gate: warnings exit 1',
    'acf employee-preflight <employeeId> --json',
  ],
  radar: [
    'acf radar   # live single-screen ops radar: health bar, kill-switch lamp, presence & backlog',
    'acf radar --hours 72 --json   # structured telemetry snapshot for dashboards & scripts',
  ],
  'init-ci': [
    'acf init-ci --provider github   # preview GitHub Actions gate workflow (doctor + sop validate + preflight)',
    'acf init-ci --provider gitlab --strict --output .gitlab-ci.yml   # write strict CI gate pipeline',
  ],
  completion: [
    'acf completion zsh   # print Zsh completion script generated from live command tree',
    'acf completion bash --install-hint   # print one-liner to add to ~/.bashrc',
    'acf completion fish | source   # enable completions immediately in Fish',
  ],
  'profile list': [
    'acf profile list   # list saved multi-environment profiles (tokens always masked)',
    'acf profile list --json',
  ],
  'profile add': [
    'acf profile add staging --url https://staging.acf.example.com --auth-mode jwt --project proj-1',
    'acf profile add prod --url https://prod.acf.example.com --auth-mode api-key --token-hint acf_****9a2f --use',
  ],
  'profile use': [
    'acf profile use staging   # switch active profile and sync CLI API URL',
    'acf profile use prod --json',
  ],
  'profile show': [
    'acf profile show   # show the currently active profile (tokens always masked)',
    'acf profile show staging --json',
  ],
  'profile remove': [
    'acf profile remove staging   # remove a saved profile from profiles.json',
    'acf profile remove staging --json',
  ],
  run: [
    'ACF_TOKEN=<admin-jwt> acf run daily-deploy --param env=staging --param region=us-east --timeout 300   # requires ADMIN JWT (`acf login`), not a scoped `acf_*` API key (exit 0/1/2/3/4)',
    'acf run daily-deploy --params-file ./ci-params.json --fail-on-approval --json   # exit 4 if blocked awaiting approval',
    'acf run daily-deploy --no-wait --json   # fire-and-forget trigger and return executionId',
    'acf run daily-deploy --ndjson   # stream NDJSON status transitions & final summary',
  ],
  'replay export': [
    'acf replay export <sessionId> --out ./fixtures/session.replay.json   # download & verify redacted fixture bundle',
    'acf replay export <sessionId> --json > ./fixtures/session.replay.json',
  ],
  'replay verify': [
    'acf replay verify ./fixtures/session.replay.json   # verify via control plane (exits 1 on drift)',
    'acf replay verify ./fixtures/session.replay.json --offline --json   # keyless CI offline schema/SHA-256/assertion check',
    'acf replay verify ./fixtures/session.replay.json --deny-tool deploy_prod --approval-tool restart_*',
  ],
  'incident list': [
    'acf incident list --status open mitigating --severity SEV1   # filter active critical war rooms',
    'acf incident list --status open --json',
  ],
  'incident create': [
    'acf incident create --title "Checkout API 503 spike" --severity SEV1 --execution <execId> --summary "Elevated 503 after deploy"',
    'acf incident create --title "Queue lag warning" --severity SEV2 --json',
  ],
  'incident postmortem': [
    'acf incident postmortem <incidentId> --out ./postmortem.md   # verify contentSha256 and write scrubbed Markdown',
    'acf incident postmortem <incidentId> --json',
  ],
  'pack list': [
    'acf pack list --category sre   # list built-in and custom SRE runbook packs',
    'acf pack list --search canary --json',
  ],
  'pack install': [
    'acf pack install sre-incident-triage-kit --dry-run --slug-prefix team-a --param env=prod   # zero-write preflight check with prefix & params',
    'acf pack install sre-incident-triage-kit --project <projectId> --collision-strategy suffix   # safe draft SOP + disabled trigger install',
    'acf pack install security-drift-audit-kit --acknowledge-risk --param cluster=prod --json   # acknowledge high-risk surface after preflight review',
  ],
  'chaos llm-failover': [
    'acf chaos llm-failover --disable-provider openai   # inspect resilience score, surviving workloads & 503 SPOFs',
    'acf chaos llm-failover --disable-provider openai --rate-limit-model "gpt-4o*" --fail-on-outage   # CI gate (exits 1 on outage)',
    'acf chaos llm-failover --disable-provider anthropic --fail-on-outage --json',
  ],
  'mcp-hub list': [
    'acf mcp-hub list   # list Enterprise MCP Hub virtual profiles, tool projections & BM25 mode',
    'acf mcp-hub list --enabled --project <projectId> --json',
  ],
  'mcp-hub inspect': [
    'acf mcp-hub inspect prod-read-only   # inspect projected tools, progressive BM25 mode & Streamable-HTTP client config',
    'acf mcp-hub inspect prod-read-only -q "postgres query" --json',
  ],
  'roundtable list': [
    'acf roundtable list   # list multi-employee roundtable discussions',
    'acf roundtable list --status active --mode debate --json',
  ],
  'roundtable show': [
    'acf roundtable show <roundtableId>   # view participants, transcript turns & decision minutes summary',
    'acf roundtable show <roundtableId> --json',
  ],
  'roundtable conclude': [
    'acf roundtable conclude <roundtableId> --out ./decision-minutes.md   # verify contentSha256 & write scrubbed Markdown',
    'acf roundtable conclude <roundtableId> --note "Approved for Q1 rollout" --json',
  ],
  'trace list': [
    'acf trace list   # list GenAI OpenTelemetry traces in the telemetry ring',
    'acf trace list --model gpt-4o --limit 25 --json',
  ],
  'trace show': [
    'acf trace show <traceId>   # inspect trace waterfall, critical path, token usage & span timings',
    'acf trace show <traceId> --json',
  ],
  'trace export': [
    'acf trace export --out ./traces.otlp.json   # export OTLP/JSON, verify payloadSha256 & write file',
    'acf trace export --trace <traceId> --out ./single-trace.otlp.json --json',
    'acf trace export --include-sample --json   # synthesize sample trace when ring is empty',
  ],
  'shift coverage': [
    'acf shift coverage   # inspect 7x24 weekly on-call coverage matrix, gaps & employee loads',
    'acf shift coverage --project <projectId> --timezone Asia/Shanghai --json',
  ],
  'shift handoff': [
    'acf shift handoff --incoming <employeeId> --hours 12 --out ./handoff.md   # verify contentSha256 & write Markdown',
    'acf shift handoff --incoming <inId> --outgoing <outId> --hours 24 --persist --json',
  ],
  'drift check': [
    'acf drift check   # run 6-dimension control-plane config drift & executor skew audit (ADMIN)',
    'acf drift check --out ./baseline.json --json   # save reusable baseline snapshot',
    'acf drift check --fail-on-drift --json   # CI gate: exit 1 when severity is drifted',
  ],
  'drift compare': [
    'acf drift compare --baseline ./baseline.json   # compare saved baseline against live control plane',
    'acf drift compare --baseline ./prev.json --current ./next.json --fail-on-regression --json',
  ],
  'profile-session': [
    'acf profile-session <sessionId>   # inspect session flamegraph summary, tool bottlenecks & optimization hints',
    'acf profile-session <sessionId> --export --out ./session-profile.md   # verify profileSha256 & markdownSha256 before writing',
    'acf profile-session <sessionId> --json',
  ],
  'config show': ['acf config show', 'acf config show --json'],
  'config set-url': ['acf config set-url http://localhost:3105'],
  // 刻意**不**演示 `set-token <明文>`：命令行 token 会进 shell history 与进程列表。
  // 帮助里的示例是 agent 最常照抄的东西，所以这里只给安全通路。
  'config set-token': [
    'ACF_TOKEN=<jwt> acf task list   # preferred: env var, never touches argv/history',
    'acf login                       # or: interactive hidden prompt, stored 0600',
  ],
};

/**
 * Walk the whole command tree and attach the matching Examples block to every
 * command that has one (leaf commands and the root). Called once from index.ts
 * after all commands are registered — the single wiring point.
 */
export function applyExamples(program: Command): void {
  const walk = (cmd: Command, path: string): void => {
    const lines = EXAMPLES[path];
    if (lines?.length) {
      cmd.addHelpText('after', `\nExamples:\n  ${lines.join('\n  ')}`);
    }
    for (const sub of cmd.commands) {
      walk(sub, path ? `${path} ${sub.name()}` : sub.name());
    }
  };
  walk(program, '');
}
