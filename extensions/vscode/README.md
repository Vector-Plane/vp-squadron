# Squadron for VS Code and Cursor

**Development preview. It has not run in a real editor yet.** This local extension shows what `squadron recovery watch` reports for each open folder. It only reads. It does not run missions, approve work, use the network or send telemetry.

## Use it without installing

From the Squadron checkout, with its dependencies installed:

```sh
npm run build
npx tsc -p extensions/vscode
code --extensionDevelopmentPath="$PWD/extensions/vscode"
```

Set these in your **user** settings. Both accept only absolute paths outside the open folders.

| Setting             | Value                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `squadron.path`     | The Squadron command, such as `/path/to/vp-squadron/dist/cli/index.js`.                                    |
| `squadron.nodePath` | Node 24.14 or later in the 24.x line. Leave it empty when the editor already finds that version in `PATH`. |

A path inside an open folder is refused, even when you set it yourself. To observe the Squadron checkout itself, build a copy in another folder:

```sh
git worktree add --detach ../vp-squadron-cli
cd ../vp-squadron-cli
npm ci && npm run build
```

Then point to that copy in your user settings, with your own paths:

```json
{
  "squadron.path": "/home/you/vp-squadron-cli/dist/cli/index.js",
  "squadron.nodePath": "/home/you/.nvm/versions/node/v24.14.0/bin/node"
}
```

## What it shows

The Squadron view is in the Explorer. After the first reading, the status bar repeats the most urgent state. It stays hidden in folders without Squadron or without a local journal. States, reasons and guidance come from [the watch](../../docs/operations/README.md#watch-for-stalled-work).

- A folder without Squadron shows "Not initialized". A runbook without a local journal shows "Database missing". Neither starts a process.
- A restored or imported copy shows that it is in quarantine, when the installed Squadron version supports it.
- When the reading fails, the view shows "Unavailable" with the reason and drops the previous reading.
- The watch names only missions that need attention or are current. The other missions appear as totals.

It reads every 30 seconds while the window has focus, one process at a time. Without focus it reads nothing and shows the age of the last reading. **Refresh** reads at once.

**Open Mission Detail** runs `mission status` once. This can take several seconds because it verifies the whole journal. The text does not update by itself.

**Prepare Command in Terminal** opens a new terminal and types a command without pressing Enter. It offers only readings and previews. Review the line before you run it.

## Limits

- The extension stays off in folders you have not trusted and in virtual workspaces.
- Settings from a folder or workspace are ignored.
- The configured paths are checked together with every link they go through. A path that passes through an open folder is refused. Two unusual links that you create yourself are not detected: a `node` in one of your own `PATH` folders that points into the project, and a link whose target uses `..` after another link. Set `squadron.nodePath` and use direct paths to avoid both.
- Only the folders open in the window count as the project. If you open just a subfolder of a repository, a command elsewhere in that repository is not refused. The view also shows "Not initialized", because it does not look in parent folders.
- Each process has a deadline of 20 seconds, or 60 for the detail, and an output limit of 1 MiB. It is stopped when it passes either, or when the window closes. If `squadron.path` is your own wrapper script, start Squadron in it with `exec`. Otherwise only the wrapper is stopped, and the process it started can outlive it. A settings change can then wait until the deadline.
- Text from the project is shown as plain text. In the detail, the editor can still offer to open a web address, as in any text file. A mission with an ID that Squadron does not accept is listed, but it cannot be opened or used in a command.
- Developed against the VS Code 1.103.1 declarations on Linux. Cursor is untested.

`src/vscode.d.ts` declares by hand the part of the editor API in use, so the extension has no dependencies.
