import {
  EventEmitter,
  StatusBarAlignment,
  TextEditorSelectionChangeKind,
  TreeItem,
  TreeItemCollapsibleState,
  Uri,
  commands,
  window,
  workspace,
  type Disposable,
  type ExtensionContext,
  type Terminal,
  type TextDocumentContentProvider,
  type TreeDataProvider,
  type WorkspaceFolder,
} from "vscode";
import {
  SquadronClient,
  failures,
  type Observation,
  type Outcome,
} from "./squadron";
import { detail, plain, rows, status, type Row } from "./view";

const interval = 30_000;
const scheme = "squadron-mission";
// Text sent before the shell reads its first line is shown twice. The editor
// reports a folder just before that line. Not every shell reports one, so the
// wait has a limit.
const shellLimit = 10_000;
const shellSettle = 300;

function shellReady(terminal: Terminal, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      for (const item of listeners) item.dispose();
      resolve();
    };
    let timer = setTimeout(finish, shellLimit);
    signal.addEventListener("abort", finish);
    const listeners = [
      window.onDidChangeTerminalShellIntegration((event) => {
        if (event.terminal !== terminal || !event.shellIntegration.cwd) return;
        clearTimeout(timer);
        timer = setTimeout(finish, shellSettle);
      }),
      window.onDidCloseTerminal((closed) => {
        if (closed === terminal) finish();
      }),
    ];
  });
}

class Node {
  constructor(
    readonly folder: WorkspaceFolder,
    // Without a row, the node stands for the folder itself.
    readonly row?: Row,
  ) {}
}

class MissionView
  implements TreeDataProvider<Node>, TextDocumentContentProvider, Disposable
{
  readonly #tree = new EventEmitter<void>();
  readonly #document = new EventEmitter<Uri>();
  readonly onDidChangeTreeData = this.#tree.event;
  readonly onDidChange = this.#document.event;
  readonly #bar = window.createStatusBarItem(
    "squadron.status",
    StatusBarAlignment.Left,
  );
  readonly #readings = new Map<string, Outcome<Observation>>();
  readonly #documents = new Map<string, string>();
  readonly #subscriptions: Disposable[];
  #abort = new AbortController();
  #reading: Promise<void> | undefined;
  #last = 0;
  #active = window.state.active;
  // One CLI process at a time, whoever asks for it.
  #turn: Promise<unknown> = Promise.resolve();

  constructor() {
    this.#bar.name = "Squadron";
    this.#bar.command = "squadron.refresh";
    const timer = setInterval(() => this.#tick(), interval);
    this.#subscriptions = [
      this.#tree,
      this.#document,
      this.#bar,
      { dispose: () => clearInterval(timer) },
      window.registerTreeDataProvider("squadron.missions", this),
      workspace.registerTextDocumentContentProvider(scheme, this),
      commands.registerCommand("squadron.refresh", () => this.refresh()),
      commands.registerCommand("squadron.openDetail", (node: unknown) =>
        this.#open(node),
      ),
      commands.registerCommand("squadron.prepareCommand", (node: unknown) =>
        this.#prepare(node),
      ),
      window.onDidChangeWindowState(({ active }) => {
        const input = active && !this.#active;
        this.#active = active;
        if (input) this.#used();
        this.#tick();
      }),
      window.onDidChangeTextEditorSelection(({ kind }) => {
        if (
          kind === TextEditorSelectionChangeKind.Keyboard ||
          kind === TextEditorSelectionChangeKind.Mouse
        )
          this.#used();
      }),
      workspace.onDidChangeWorkspaceFolders(() => this.#restart()),
      workspace.onDidGrantWorkspaceTrust(() => this.#restart()),
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("squadron")) void this.#restart();
      }),
    ];
    this.#render();
    this.#tick();
  }

  dispose() {
    this.#abort.abort();
    for (const item of this.#subscriptions) item.dispose();
  }

  refresh() {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  getTreeItem(node: Node) {
    const { row, folder } = node;
    if (!row)
      return new TreeItem(
        plain(folder.name),
        TreeItemCollapsibleState.Expanded,
      );
    const item = new TreeItem(row.label);
    item.description = row.description;
    item.tooltip = row.tooltip ?? row.label;
    if (row.prepare) item.contextValue = row.mission ? "mission" : "project";
    if (row.mission)
      item.command = {
        command: "squadron.openDetail",
        title: "Open Mission Detail",
        arguments: [node],
      };
    return item;
  }

  getChildren(node?: Node): Node[] {
    const folders = this.#folders();
    if (!node && folders.length !== 1)
      return folders.map((folder) => new Node(folder));
    const folder = node?.folder ?? folders[0];
    const reading = this.#readings.get(folder.uri.toString());
    const list = reading
      ? rows(reading, Date.now())
      : [{ label: "Not read yet" }];
    return list.map((row) => new Node(folder, row));
  }

  provideTextDocumentContent(uri: Uri) {
    return (
      this.#documents.get(uri.toString()) ??
      "Open this mission again from the Squadron view.\n"
    );
  }

  // The manifest already turns the extension off in these workspaces.
  #folders() {
    if (!workspace.isTrusted) return [];
    return (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme === "file",
    );
  }

  // Only the user's own value counts, even if a scope mistake lets a
  // repository set one.
  #client() {
    const settings = workspace.getConfiguration("squadron");
    return new SquadronClient(
      {
        path: settings.inspect("path")?.globalValue,
        nodePath: settings.inspect("nodePath")?.globalValue,
      },
      this.#folders().map((folder) => folder.uri.fsPath),
    );
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(work);
    this.#turn = result.catch(() => undefined);
    return result;
  }

  #due() {
    return Date.now() - this.#last >= interval - 1000;
  }

  // The editor can keep reporting that a window in use has no focus. A key or
  // click in it then starts the reading that is due. The timer never does.
  // Another extension can cause the same events with a command or a long task.
  #used() {
    if (this.#due()) void this.refresh();
  }

  #tick() {
    if (window.state.focused && this.#due()) void this.refresh();
    else this.#render();
  }

  async #restart() {
    this.#abort.abort();
    this.#abort = new AbortController();
    await this.#reading;
    this.#readings.clear();
    this.#last = 0;
    this.#tick();
  }

  async #read() {
    const { signal } = this.#abort;
    this.#last = Date.now();
    const client = this.#client();
    for (const folder of this.#folders()) {
      const reading = await this.#exclusive(() =>
        client.watch(folder.uri.fsPath, signal),
      );
      if (signal.aborted) return;
      this.#readings.set(folder.uri.toString(), reading);
      this.#render();
    }
  }

  #render() {
    const now = Date.now();
    const folders = this.#folders();
    const all = folders.map((folder) => ({
      name: plain(folder.name),
      ...status(this.#readings.get(folder.uri.toString()), now),
    }));
    const [first] = all.toSorted((a, b) => b.rank - a.rank);
    if (first?.rank) {
      this.#bar.text = first.text;
      this.#bar.tooltip = all
        .map((s) => `${s.name}: ${s.text.replace(/^\$\(\w+\) /, "")}`)
        .join("\n");
      this.#bar.show();
    } else this.#bar.hide();
    this.#tree.fire();
  }

  async #open(node: unknown) {
    if (!(node instanceof Node) || !node.row?.mission) return;
    const { folder } = node;
    const { mission } = node.row;
    const { signal } = this.#abort;
    const reading = await this.#exclusive(() =>
      this.#client().mission(folder.uri.fsPath, mission, signal),
    );
    if (signal.aborted) return;
    if (!reading.ok) {
      // Notifications render links, so they only carry fixed text.
      void window.showWarningMessage("Squadron: " + failures[reading.reason]);
      return;
    }
    const uri = Uri.from({
      scheme,
      path: `/${mission}.txt`,
      query: folder.uri.toString(),
    });
    this.#documents.set(uri.toString(), detail(reading.value, Date.now()));
    this.#document.fire(uri);
    await window.showTextDocument(uri, { preview: true });
  }

  async #prepare(node: unknown): Promise<void> {
    if (!(node instanceof Node) || !node.row?.prepare) return;
    const line = this.#client().commandLine(node.row.prepare);
    if (line === null) {
      void window.showWarningMessage(
        "Squadron: No command was prepared. Check squadron.path and squadron.nodePath in your user settings.",
      );
      return;
    }
    // A new terminal, so the text does not join the unfinished line of another.
    // A program that the shell startup runs can still receive it.
    const terminal = window.createTerminal({
      name: "Squadron",
      cwd: node.folder.uri,
      message:
        "Squadron types a command here. It runs only if you press Enter.",
    });
    const { signal } = this.#abort;
    terminal.show();
    await shellReady(terminal, signal);
    if (terminal.exitStatus !== undefined) return;
    // Some shells answer the terminal by themselves, which also counts as input.
    // Earlier input can leave the line drawn wrong even after it is cleared, so
    // another try needs another terminal.
    const again = "Open New Terminal";
    if (!signal.aborted && terminal.state.isInteractedWith) {
      const answer = await window.showWarningMessage(
        "Squadron: This terminal received input first, so no command was typed in it.",
        again,
      );
      if (answer !== again) return;
      if (!signal.aborted) return this.#prepare(node);
    }
    if (signal.aborted) {
      void window.showWarningMessage(
        "Squadron: The folders or settings changed, so no command was typed. Choose it again.",
      );
      return;
    }
    terminal.sendText(line, false);
  }
}

export function activate(context: ExtensionContext) {
  context.subscriptions.push(new MissionView());
}
