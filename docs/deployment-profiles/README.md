# First run and operating profiles

Use a trusted Linux x64 host and Node 24.14 through 24.x. Run the reviewed executable directly, or follow the [private installation guide](../install-update-uninstall/README.md). An operator can run project commands without a user setup. In that case repository defaults apply. A bare invocation needs a terminal for both input and output. In CI it returns guidance and exit 2. Help and version do not load the project.

## Interactive path

Run `squadron` in an authorized directory. Choose Quick, Advanced, a reviewed YAML import or Offline. Remote is explicitly unavailable. Exit before choosing a local mode to leave no draft. Selecting a mode starts a recoverable local draft. Enter keeps the displayed value. Advanced settings use a short workspace alias and five numbers separated by spaces. Enter `back` to revise, `cancel` to pause or `apply` to confirm the first settings. To change settings that exist, or to create them in a folder that already has a project, the wizard shows the changes and asks for [a new code](../governance/README.md#decisions-with-a-typed-code) in place of that word. Enter saves nothing, and you can then ask for another code, go back or pause. Operator settings do not authorize billing, credentials, provider sessions or migration.

The console shows the current directory and registered project. Choose 1 for aliases, 2 to inspect or preview adoption, 3 for diagnostics and 4 for recovery. Choose q to exit. Type `scan` to inspect an unregistered product, `adopt` to initialize it and `register` after reviewing the private mapping. Open each intended product directory explicitly. Type `/control` for Mission Control, `/events` for the live transcript, `/palette` to search commands and `/compose` to write a longer question. Mission Control and the transcript are read-only and do not check runbook files. Use `/status` for that check. Rule file changes hide data within about a second. A restriction recorded in the journal applies at the next read, which can take longer with a large or busy journal. A palette command marked WRITE shows its exact line and runs only after you type `run`. The palette never adds `--execute`. Outside the console use `observe watch`. It prints plain text without a terminal or with `TERM=dumb`. Selection only changes a preference. Empty targets still need a reviewed [Foundry plan](../foundry.md). Existing instructions, application sources and sibling harnesses remain under your control.

### Compose a question

`/compose` opens an editor for text of several lines. Enter adds a line. Ctrl+D submits the text and shows the same private preview as `squadron ask --preview`. Nothing is sent to an agent. Esc or Ctrl+C returns to the console and keeps the draft. Ctrl+P and Ctrl+N recall texts that you submitted, Ctrl+Z undoes a change, Ctrl+U clears to the start of the line and Ctrl+X clears everything.

- A paste goes into the text as data. Control sequences are removed and counted. A paste that would pass 4096 bytes is refused whole.
- Text that looks like a credential is refused. It stays in the draft for you to correct and never enters the history.
- The draft and up to 50 recalled texts stay in memory until the console closes. They are not written to disk.
- With `TERM=dumb`, type or paste line by line. Type `.` alone to submit, or `.show`, `.last`, `.clear` and `.cancel`.

At another console question, several lines that arrive together answer nothing and go to the draft. In the palette a pasted line break chooses no command. Both protections have limits:

- The palette needs a terminal that marks pastes (bracketed paste). Without the marks, a pasted line break there acts like Enter.
- A console question also recognizes lines without marks when they arrive less than about 40 ms apart. Lines that arrive further apart, for example over a slow connection, count as typed. So does one pasted line that ends in a line break.
- One line that arrives while a command of the console runs answers the next question. Several such lines answer nothing and go to the draft.
- A text that contains the end mark of a paste (`ESC [201~`) ends the paste early if the terminal does not remove it. What follows counts as typed.
- Control characters in a text keep their effect at a question if the terminal does not remove them. Ctrl+Z and Ctrl+\ can suspend or close the console, and Ctrl+D can close it. The rest of the text then reaches the shell. The Ctrl+C character is handled as below.

Read a text from an unknown source before you paste it, and paste it in `/compose`, where Enter only adds a line.

If a paste stays open at a question, press Ctrl+C. This discards the whole paste and returns to the question. An empty line never ends a paste. After Ctrl+C the console also drops what still arrives, until the end mark or until nothing arrives for 1.5 seconds. Text of the same paste that arrives after a longer pause counts as typed. Without an open paste Ctrl+C closes the console after the same wait. Pressing it again only restarts the wait. If text arrives during the wait, the console drops it and stays open.

While the console itself reads or checks something and no question is open, Ctrl+C closes it at once. The rest of a paste then reaches the shell, which can run it. During a palette command Ctrl+C ends only that command. The console stays open, and one line that still arrives answers the next question.

Outside the editor the terminal cuts a line at 4095 bytes, so a line of that length is refused whole.

Wide characters and combining marks keep their position. Joined emoji and characters that show nothing, such as fillers, appear as `?` in the editor and stay unchanged in the text. The layout of right-to-left text depends on the terminal.

The wizard uses plain text and accepts keyboard input without color codes. A second bare invocation opens the console. Run `squadron setup` to reconfigure. A pending checkpoint offers resume, review or confirmed restart. A crash during APPLYING requires reconciliation. An unchanged baseline allows the approved write, a matching installed digest finalizes the receipt and a divergent file blocks recovery. Restart never discards the journal. Manual editing during setup is unsupported.

Changing profiles in Advanced setup can lower the draft's worker limit and switch documentation to offline. Review the resulting values before applying. Returning to a more permissive profile keeps the tighter settings. While a draft is paused, `config show` still describes the installed settings. During APPLYING, reconcile the interrupted write before starting over.

## Declarative path

Run these commands from the reviewed checkout, adjusting the executable path. They change operator settings only on execution.

With `--execute`, `config apply`, `config restore` and `setup` need [a code that you type](../governance/README.md#decisions-with-a-typed-code), because the settings apply to every project of your account. The terminal shows each change, the whole new settings and what they forbid. A new project, which is a folder without `.squadron` and `runbook`, needs no code. Its first `setup` creates the settings if the account has none. If settings exist, `setup --quick` and the Quick mode of the wizard keep them as they are and say so. Other values, from `--config` or another mode, would change the projects that you already have, so they need the code. If a confirmed change is interrupted, repeat it with the same file. It finishes without another code.

Nobody can type a code in CI. On a runner without saved settings, run `setup --non-interactive --config FILE.yaml --execute` from an empty folder before you enter the project. Inside a repository that already has a `runbook` folder the answer is `TERMINAL_REQUIRED`.

```sh
squadron profiles list
squadron config validate --config examples/setup/offline.yaml
squadron config plan --config examples/setup/offline.yaml
squadron setup --non-interactive --config examples/setup/offline.yaml --execute
squadron config show
squadron deployment plan
squadron doctor --json
```

Use `config apply --config FILE.yaml --execute` for a reviewed change. Preview `config restore` before adding `--execute` to return to the previous validated settings when available. Keep a protected external copy. If settings are malformed, inspect `doctor`, preserve the original and restore a known good file manually. Recovery of project history uses [a separate backup](../data-governance/README.md). Config validation rejects unknown keys, invalid aliases, duplicate keys, unsafe tags and unsupported profiles. Never enter a secret.

Supply each option once. Use the wizard or a reviewed settings file to select Offline. Use `--target` with the bare console for project selection. Restore accepts no replacement configuration file and requires a READY checkpoint whose digest still matches the installed file. If it refuses after an external edit, preserve that edit and review a new plan.

| Profile | Effective scope |
| --- | --- |
| STANDALONE | Local SQLite and foreground loopback services. Documentation starts offline. A reviewed setting plus explicit online command and project authorization are all necessary for publisher requests. |
| OFFLINE | Local operation, no remote documentation. Local loopback remains available. No OS firewall or control of unrelated programs. |
| CI_CD | Isolated local runner with declarative setup, no listeners, host configuration or plugin activation. Set CI and isolate all four user directories. |
| LOCAL_TEAM, SELF_HOSTED, ENTERPRISE, DISTRIBUTED | Blocked. Require verified identity, authorization, transport, storage and recovery boundaries beyond this build. |

[Profiles](../../config/operations/profiles.yaml) and [settings](../../schemas/setup.schema.json) are versioned independently of project records. Project denies accumulate. The lower parallel, attempt and wall-clock ceilings govern Maestro. Retention defines a review interval. No files are automatically purged. Before changing profiles pause active work and review mission, plugin and skill pins. Restart any running service. Policy changes can invalidate approvals and require replanning. Never edit historic locks.

## Locations and operation

Linux uses absolute XDG base directories with these fallbacks. Each location has a private Squadron subdirectory. Use trusted parents outside source trees, directory mode 0700 and settings mode 0600.

| Default | Contents |
| --- | --- |
| ~/.config/squadron | settings.yaml |
| ~/.local/state/squadron | setup journal and draft projections |
| ~/.local/share/squadron | Operator registry, distribution, backups and exports |
| ~/.cache/squadron | Reserved cache location |
| Project root | .squadron and runbook, separate per project |

`start` runs the authenticated [Workbench](../workbench/README.md) in the foreground, on the saved port. Stop with Ctrl+C in that same terminal. `status` runs read-only diagnostics. A pairing file alone cannot prove liveness. Check port availability at bind. No autostart, remote listener, signal-by-PID or global installation occurs. **Environment** shows workspace membership by alias for the bound project, local setup, space, retention and backup receipts. Validate actual files before restoring.

Windows, WSL, macOS and container profiles have no measured installer support. No paid provider, telemetry backend, update channel or secret storage is required. Restore and storage remain scoped to a trusted local operator. Review the [community release policy](../../GOVERNANCE.md) before distribution.
