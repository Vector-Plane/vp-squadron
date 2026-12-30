// The part of the editor API that this extension uses, copied by hand from the
// declarations in VS Code 1.103.1. It avoids a dependency. Update it together
// with engines.vscode.
declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }
  export type Event<T> = (listener: (event: T) => unknown) => Disposable;
  export class EventEmitter<T> implements Disposable {
    readonly event: Event<T>;
    fire(data: T): void;
    dispose(): void;
  }
  export interface ExtensionContext {
    readonly subscriptions: Disposable[];
  }
  export class Uri {
    static from(parts: {
      readonly scheme: string;
      readonly path?: string;
      readonly query?: string;
    }): Uri;
    readonly scheme: string;
    readonly fsPath: string;
    toString(): string;
  }
  export interface Command {
    title: string;
    command: string;
    arguments?: unknown[];
  }

  export enum TreeItemCollapsibleState {
    None = 0,
    Collapsed = 1,
    Expanded = 2,
  }
  // The editor also accepts MarkdownString in tooltip. Leaving it out keeps
  // project text from becoming Markdown by accident.
  export class TreeItem {
    constructor(label: string, collapsibleState?: TreeItemCollapsibleState);
    description?: string;
    tooltip?: string;
    command?: Command;
    contextValue?: string;
  }
  export interface TreeDataProvider<T> {
    readonly onDidChangeTreeData?: Event<void>;
    getTreeItem(element: T): TreeItem;
    getChildren(element?: T): T[];
  }
  export interface TextDocumentContentProvider {
    readonly onDidChange?: Event<Uri>;
    provideTextDocumentContent(uri: Uri): string;
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2,
  }
  export interface StatusBarItem extends Disposable {
    name: string | undefined;
    text: string;
    tooltip: string | undefined;
    command: string | undefined;
    show(): void;
    hide(): void;
  }
  export interface WindowState {
    readonly focused: boolean;
    // Turns true with a key or click, and false about a minute after the last.
    readonly active: boolean;
  }
  export enum TextEditorSelectionChangeKind {
    Keyboard = 1,
    Mouse = 2,
    Command = 3,
  }
  export interface Terminal {
    // Undefined while the terminal is open.
    readonly exitStatus: { readonly code: number | undefined } | undefined;
    readonly state: { readonly isInteractedWith: boolean };
    show(): void;
    sendText(text: string, shouldExecute?: boolean): void;
  }

  export namespace window {
    const state: WindowState;
    const onDidChangeWindowState: Event<WindowState>;
    const onDidChangeTextEditorSelection: Event<{
      readonly kind: TextEditorSelectionChangeKind | undefined;
    }>;
    function createStatusBarItem(
      id: string,
      alignment?: StatusBarAlignment,
    ): StatusBarItem;
    function registerTreeDataProvider<T>(
      viewId: string,
      provider: TreeDataProvider<T>,
    ): Disposable;
    const onDidCloseTerminal: Event<Terminal>;
    const onDidChangeTerminalShellIntegration: Event<{
      readonly terminal: Terminal;
      readonly shellIntegration: { readonly cwd: Uri | undefined };
    }>;
    function createTerminal(options: {
      name?: string;
      cwd?: Uri;
      message?: string;
    }): Terminal;
    function showWarningMessage(
      message: string,
      ...items: string[]
    ): PromiseLike<string | undefined>;
    function showTextDocument(
      uri: Uri,
      options?: { preview?: boolean },
    ): PromiseLike<unknown>;
  }

  export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
  }
  export interface WorkspaceConfiguration {
    inspect(section: string): { globalValue?: unknown } | undefined;
  }
  export namespace workspace {
    const isTrusted: boolean;
    const workspaceFolders: readonly WorkspaceFolder[] | undefined;
    const onDidChangeWorkspaceFolders: Event<unknown>;
    const onDidGrantWorkspaceTrust: Event<void>;
    const onDidChangeConfiguration: Event<{
      affectsConfiguration(section: string): boolean;
    }>;
    function getConfiguration(section: string): WorkspaceConfiguration;
    function registerTextDocumentContentProvider(
      scheme: string,
      provider: TextDocumentContentProvider,
    ): Disposable;
  }

  export namespace commands {
    function registerCommand(
      command: string,
      callback: (argument?: unknown) => unknown,
    ): Disposable;
  }
}
