import { version } from "../config/version.js";

const usage = `Squadron ${version} | JSON output | Node 24
  squadron (interactive setup or workspace console)
    In the workspace console: /help /status /control /events /palette /exit
  setup [--quick | --non-interactive --config FILE.yaml] [--execute]
  config show                         config validate [--config FILE.yaml]
  config plan (--quick | --config FILE.yaml)
  config apply (--quick | --config FILE.yaml) [--execute]
  config restore [--execute] (matching READY checkpoint)
  profiles list|inspect --profile NAME    deployment plan [--profile NAME]
  workspace add --id ALIAS --target DIR [--workspace GROUP] [--execute]
  workspace list|select|inspect|remove|link|impact|graph|export|import|reconcile
  workspace plan|run|resume --mission ID [--step] [--execute]
  distribution inspect|verify   install|update|rollback|uninstall
    --file RELEASE.tgz --sha256 SHA256 [--execute [--confirm PLAN_ID]]
    These four, config apply|restore and setup of an existing project ask you for a
    new code in a terminal when you add --execute.
    In a new project setup --quick keeps the settings that you already have
    update|rollback also accept --project DIR, repeatable, to check for active work first
  data inventory|retention     backup create|verify|restore --id NAME [--digest SHA256]
  backup key create --output FILE [--execute]   private recovery key, new file outside the project
  backup create --id NAME --encrypt [--execute]
  backup verify|restore --id NAME --identity FILE   open an encrypted backup with a key file
  backup drill --id NAME [--identity FILE] [--execute]
    Restore into a private quarantined copy, check it, remove it and record the result.
    A large history can take more than a minute.
  export|import --id NAME [--scope summary|public] [--execute] [--digest SHA256]
  ui [--port 4350] [--live]  Local Workbench, --live adds loopback laboratory controls
  events replay [--after SEQUENCE]   live start|status|stop
  exchange search|info|list|audit|doctor    exchange install HANDLE --plan
  start | status | stop (foreground Ctrl+C)   --version
cd into the approved workspace first. --target must be an existing descendant or .
  init --target PATH [--dry-run]        doctor --target PATH
  discover [--incremental]             knowledge query [--scope project]
  knowledge query --text "WORDS" [--kind ADR|Spec|Evidence|Documentation...]
    Read-only local text search over records and documentation sources.
  lesson list                          lesson evidence --run-id ID | --mission ID
  lesson propose --file lesson.yaml [--execute]     lesson revoke --id ID [--execute]
  lesson approve --id ID [--execute [--confirm DIGEST]]
    You write each lesson. Approval asks for a new code in a terminal and lasts
    90 days, 180 at most.
  kernel status [--offline]             journal head and projection consistency
  recovery inspect --offline --json     read-only local journal diagnosis
  recovery watch --offline --json [--for SECONDS]
    Read-only stall check. Follows for 1 to 3600 seconds, one line per change.
  recovery release [--target DIR] [--execute [--confirm DIGEST]]
    Review and lift the quarantine of a restored or imported project.
  recovery settle [--target DIR] [--id RECEIPT] [--execute [--confirm DIGEST]]
    List open receipts from an imported copy, or cancel one after a preview.
  runtime status [--offline]            local resource sample and parallel limit
  architecture fitness [--target DIR]   agents capabilities
  ask --preview [--optimize] [--consensus] [--agent NAME] [--budget BYTES] "QUESTION"
    Local preview only. Avoid secrets in command history.
  agents list                          capabilities evaluate
  agents recommend --role ROLE [--provider codex|claude-code|gemini|grok] [--critical] [--exclude IDS]
    [--task routine|coding|visual|complex] [--effort LOW|MEDIUM|HIGH|XHIGH|MAX]
    Offline planning only. A model recommendation grants no execution authority.
  agents run --agent claude|codex --file PROMPT.md (--files PATH,PATH | --reach commit)
    [--base SHA] [--lessons DIGEST] [--path DIR,DIR] [--budget USD] [--id NAME] [--execute]
    --files offers exactly those committed files. --reach commit offers all of them.
    --base refuses if HEAD is no longer the reviewed revision.
    --lessons repeats the digest of the lessons in the preview. Needed to send any.
    Experimental, Linux with bubblewrap. Needs .squadron/policies/agent-runner.yaml
    and agents allow.
    Works in a detached worktree and returns a diff for review. Nothing is applied.
  agents inspect --id RUN --agent claude|codex [--budget USD] [--execute]
    Another call reads the finished diff of RUN and records findings. Advice only.
    Its cost counts in the project total, never in the budget of a mission.
  agents findings --id RUN             recorded findings about the diff of RUN
  agents allow [--digest SHA256] [--execute]
    Record operator consent for the reviewed opt-in, outside the project. This, agents
    settle and a higher agents limit ask you for a new code in a terminal.
  agents settle --id NAME --budget USD [--confirm NAME] [--execute]
    Declare or correct the cost of an interrupted or unmeasured run. Never
    repeats the call. --confirm is optional and has to match --id.
    With --agent claude|codex: a cost that no project here holds.
  agents limit [--budget USD [--confirm USD]] [--execute]
    Spending limit over all projects, US$ 5 at first. Lowering it needs no code.
  agents limit --agent claude|codex --window 5h|7d --calls N [--execute]
    State the calls that the provider allows. Used only to show a percentage.
  agents usage [--mission ID]          cost, tokens and local call counts
  agents copies                        separate working copies, their owner and expiry
  agents chat --mission ID [--client claude-code|copilot|cursor] [--execute]
    Prepare a separate copy of the task that waits for an editor chat, and a sentence with
    a key to paste there. Renewal requires a current, eligible reservation before expiry.
    The editor chat is not sandboxed by Squadron.
    The chat reads the task and returns its work through mcp serve --chat RUN, which the
    copy already names. Decide on the returned diff with mission decide.
  agents release --id RUN [--execute]  end that hand-over and keep its copy
  agents clean --id NAME [--digest SHA256 | --confirm NAME] [--execute]
    Remove the worktree that an interrupted run left behind. The preview lists
    its changed files. Removing those needs the digest that it shows.
  agents review --id RUN [--decision accept|reject|retry [--reason TEXT] [--digest DIFF] --execute]
    Answer the exact diff of a mission run. Nothing is applied. This and mission decide
    show everything and ask you for a new code in a terminal. --digest is optional in both.
  squad show                           names, areas and titles of the squad
  squad set --file squad.yaml [--execute]     squad draw [--execute]
    The file has the version and the squad that squad show prints. A draw changes only
    names. Presentation only: no permission or task assignment depends on it.
  route explain [--role discovery] [--domain typescript] [--effort LOW] [--critical] [--illustrate] [--exclude IDS] [--budget N]
  spec validate [--strict]             adr list
  mission plan [--file graph.yaml]     mission run|pause|resume|status [--mission demo]
  mission pause --cancel-agents        end a running agent call. Its cost can stay unknown
  mission inbox [--json]
    List up to 50 items that need your attention across permitted missions.
    Use the command on a card to inspect it. The list records no decision.
  mission decide --mission ID --task TASK [--answer KEY [--reason TEXT] --digest SHA256 --execute]
    Show or answer what a held task waits for. If eligible, use mission resume
    unless a mission advance with --wait is open. With reject or retry of a diff, --reason
    records one line of up to 200 characters. Never put a secret in it.
  mission autonomy --mission ID [--mode ASSISTED|CONTINUOUS] [--execute] [--confirm DIGEST]
    Show or change who takes the next approved step. No mode accepts a diff or confirms a commit.
    CONTINUOUS asks you for a new code in a terminal. ASSISTED does not.
  mission advance --mission ID [--execute [--file message.txt] [--wait MINUTES]]
    Take the next approved step. CONTINUOUS repeats until something needs you.
    With your commit message it also prepares and checks the delivery. You commit.
    In CONTINUOUS, --wait keeps the command open up to 240 minutes. It goes on when you
    answer a diff or a question, 10 times at most.
  mission context --mission ID
    Size of the prompt, file list and lessons of each agent task against its limits. Exit 2 near one.
  mission handoff --mission ID [--execute]
    Show or write a small private file with the recorded state of the mission, for you or the
    next session. It starts nothing. The complete journal is handoff export.
  mission acknowledge --mission ID [--reason TEXT] [--execute --confirm DIGEST]
    Mark the current failure as seen. Stops its alert only. The mission stays blocked.
  mission summary --mission ID [--max-bytes 4096..65536] [--at SEQUENCE] [--json]
    What one mission did, what it waits for and what is uncertain, each with its
    source event. No AI and no change. Exit 2 when a record could not be read.
  mission summary --mission ID --file FILE.yaml
    Whether a copy saved with --json still matches this journal. Exit 2 when it
    does not.
  mission summary --mission ID --task TASK
    The text about the mission that the agent of this task would receive now, and
    whether the project sends it. Nothing is sent.
  mission drift --mission ID [--execute]
    Compare an open mission with its source, locks, policy, checkpoint and time
    budget. Changes no mission. Exit 2 on any alert. --execute records a new result.
  delivery prepare --mission ID --file MESSAGE.txt [--id NAME] [--execute]
    Join the accepted diffs of a finished mission in one exact commit, outside the project.
  delivery check --id NAME [--execute]   run the checks of the opt-in on that commit, no network
  delivery commit --id NAME [--execute]
    Show the whole change. With --execute, type a new code in a terminal to put
    that commit in the current branch. Fast-forward only. Nothing is pushed.
  delivery reconcile --id NAME [--execute]   finish or explain an interrupted commit
  delivery discard --id NAME [--execute]     close a delivery that has no commit
  delivery revert --id NAME [--file MESSAGE.txt] [--execute]
    Prepare a second commit that takes a delivered one back. Check and commit it like any other.
  delivery status [--id NAME]          deliveries and receipts, read-only
  decision status --mission ID         counts only, latest 100 local requests
  decision inbox --mission ID          local advisory requests only, no mail or approval
  decision inspect --mission ID --id HASH
    Inbox and inspect show the mission for invalidated entries but hide
    the request ID, task, topic, question, digest and prior response state.
  decision request --mission ID --task TASK --topic TOPIC [--digest HASH --execute]
    topics: architecture, database, product, security, integration, platform
  decision respond --mission ID --id HASH --version 1 --action clarify|defer|abstain --execute
  mission passport --mission ID        local revision and checkpoint evidence, read-only
  mission validation-plan --mission ID inventory-based validation preview, no execution
  checkpoint list                      api serve --port 4317
  runbook validate|index|reconcile|status|migrate
  runbook restore [--execute]          Preview by default. Requires a reviewed runbook and no existing database.
  runbook append --file record.yaml --execute
  runbook export|handoff export --id NAME
  handoff import --file bundle.yaml --execute
  harness init [--execute]             harness catalog
  verify --run-id ID                   evidence list | quality status | report executive|technical
  Exit 2 for a blocked report decision. Runbook validation checks structure separately.
  foundry discover | plan --file INPUT.yaml | scaffold [--execute] | reconcile [--file INPUT.yaml] [--execute]
  blueprint list | inspect --id ID [--version RELEASE] | validate
  stack inspect | resolve | drift [--component DIR] [--technology NAME]
  docs discover | resolve | refresh | status | export [--execute]
  docs project --file public.yaml [--execute]
  docs query --component DIR --technology NAME --topic TOPIC [--task ID] [--version RELEASE]
  docs rate --id CONSULTATION --useful yes|no [--dry-run]
  Registry commands default offline. Explicit --online --technology NAME for resolve/refresh only.
  docs build [--sample]                docs preview --port 4318
  skills list|inspect|validate|discover|resolve|lock|evaluate|run|resume|export|install|approve|revoke|deprecate|plan-update|propose
  git status|validate-message --file message.txt|commit-message|commit   runbook skills
  git worktree-plan   read-only primary checkout review, excludes ignored files
    PLANNED requests isolation review only. Counts local registrations, including stale ones.
  plugins discover|list|inspect|validate|scaffold|plan-install|install|approve|activate|invoke|deactivate
  plugins status|health|capabilities|plan-update|update|rollback|lock|verify|export|import|conformance|audit|revoke
  host discover|list|inspect|doctor|configure|rollback|capabilities|conformance   runtime list|health
  harness discover|list|inspect|plan|report     session list|export-handoff|resume|cancel
  control-center start   opens the Workbench, use ui             mcp serve
  intent inspect --file intent.yaml         requirements validate    trace explain --id NODE
  intent approve|reject --mission ID [--id CHANGE] [--digest HASH] [--execute]
    Preview shows the exact text and its digest. --execute asks for a new code in a
    terminal. Approving a change also needs --successor NEW.
  intent history --mission ID [--json]  requests, changes and decisions, read-only
  graph export      impact plan --path FILE   mission simulate --file graph.yaml --dry-run
  policy explain --action NAME     approval status     tools list|inspect|authorize|invoke
  approval revoke --id delivery-NAME [--execute]
    No code can commit it afterwards. --external records a refusal for a trusted host instead.
  trust inventory|sbom    provenance record|verify --id ID --path FILE    release propose|readiness
  observe status [--offline]            local mission, wave and task totals
  observe watch [--json]                full-screen Mission Control, or one text or JSON reading
    Runbook files are not checked. For one line per change use recovery watch.
  maestro serve --offline --execute     Linux foreground supervisor in current project
  maestro status --offline              local supervisor and queue totals
  maestro submit|resume --mission ID --offline --execute
    Run a planned or explicitly paused local mission. One bounded crash recovery.
  maestro submit --mission ID --due-at UTC --latest-start UTC --offline --execute
    One local claim window, UTC ISO with milliseconds and Z, within 16h.
    Missed windows require manual review. Closing the client leaves work queued.
  schedule plan --id NAME --file graph.yaml --start UTC --every MINUTES
    --window MINUTES --until UTC --runs N [--execute]
    Draft a recurring local mission. Every 15 minutes or more, for up to 30 days.
  schedule activate --id NAME [--execute [--confirm DIGEST]]   asks for a new code in a terminal
    Preview the next dates, then consent to them. Also resumes a held schedule.
  schedule hold|end --id NAME [--execute]   pause it, or retire it for good
  schedule list                         state, next dates and skipped starts
    Runs only while maestro serve is running. A missed start never runs late.
  maestro doctor --offline              inspect timing and required intervention
  maestro drain --offline --execute     finish current work, keep the queue and end the service
  maestro pause --offline --execute     pause current work and keep the service running
  maestro stop --offline --execute      pause current work, cancel the queue and end the service
    Ctrl+C or SIGTERM stops the service, pauses current work and keeps the queue.
  maestro autoresume [--mode ON|OFF] [--execute]
    Show or preview the shutdown recovery setting. The default is OFF.
    ON requires a typed code in a terminal. OFF requires no code.
  observe review [--offline]            SPEC and ADR reference gaps, no approval
  observe timeline|trace   budget status|forecast    conformance catalog|run|report
  Use --execute only for reviewed operations. It cannot grant restricted authority.
--target defaults to . after adoption. Input files relative to target. Handoff import reads from workspace.
Run traffic using node dist/cli.js run in the reviewed sibling. Only agents run, agents inspect and a mission can call a provider.
Only delivery commit can add a commit to your project, after you type a new code. No push or deployment.`;

export function help(columns: number) {
  return wrapAscii(usage, columns);
}

// For trusted ASCII labels and the command reference only. Break long lists
// at alias separators and keep pipes independent of terminal dimensions.
export function wrapAscii(text: string, columns = process.stdout.columns) {
  if (!Number.isInteger(columns) || columns < 1) return text;
  const lines: string[] = [];
  const indent = columns >= 24 ? "    " : "";
  for (let line of text.split("\n")) {
    while (line.length > columns) {
      const prefix = line.slice(0, columns);
      const split = Math.max(
        prefix.lastIndexOf(" "),
        prefix.lastIndexOf("|") + 1,
      );
      const end = split > indent.length ? split : columns;
      lines.push(line.slice(0, end).trimEnd());
      line = indent + line.slice(end).trimStart();
    }
    lines.push(line);
  }
  return lines.join("\n");
}
