import { posix } from "node:path";
import ts from "typescript";
import { discover, read } from "../discovery/index.js";
import { safeLabel } from "../discovery/analyze.js";
import { SourceDenied } from "../governance/index.js";
import { digest, target } from "../policies/files.js";

const version = "architecture-fitness/3";
const referenceLimit = 50000;
const core =
  /^src\/(?:core|kernel|domain|graph|maestro|policies|assurance|governance|control-api|planning|recovery)\//;
const plugin = /^(?:src\/)?plugins\//;
const providers =
  /^(?:openai|@anthropic-ai\/sdk|@google\/(?:generative-ai|genai)|@azure\/openai|@aws-sdk\/client-bedrock-runtime|@ai-sdk\/[^/]+)(?:\/|$)/;
const database =
  /^(?:node:sqlite|sqlite3?|better-sqlite3|pg|mysql2?|mongodb|@prisma\/client)(?:\/|$)/;

const adapter = /^src\/adapters\//;
// Approved lessons and the facts of a mission, each with the step that selects
// them for one call. They never decide what a run may do. Of the adapters, only
// the ones that put them in a prompt can read them.
const advice = [
  {
    rule: "LESSON_AUTHORITY",
    source: /^src\/(?:knowledge|adapters\/runner)\/lessons\.ts$/,
    adviser: /^src\/adapters\/runner\/(?:index|lessons|mission)\.ts$/,
  },
  {
    rule: "SUMMARY_AUTHORITY",
    source: /^src\/(?:distillation\/.+|adapters\/runner\/summary)\.ts$/,
    adviser: /^src\/adapters\/runner\/(?:summary|mission)\.ts$/,
  },
];

type Finding = { rule: string; paths: string[]; dependency?: string };
type ImportGap =
  "UNKNOWN_IMPORT" | "UNRESOLVED_LOCAL_IMPORT" | "OUT_OF_SCOPE_IMPORT";
type GapDetail =
  | { code: "NO_SOURCE" | "NESTED_PROJECT" | "EXCLUDED_INPUT" | "SYNTAX_ERROR" }
  | { code: ImportGap; path: string; line: number };

// Tarjan components identify cyclic groups without enumerating simple cycles.
function cycles(graph: Map<string, Set<string>>) {
  const indices = new Map<string, number>(),
    low = new Map<string, number>();
  const active = new Set<string>(),
    stack: string[] = [];
  const groups: string[][] = [];
  function visit(path: string) {
    low.set(path, indices.size);
    indices.set(path, indices.size);
    active.add(path);
    stack.push(path);
    for (const child of graph.get(path)!) {
      if (!indices.has(child)) {
        visit(child);
        low.set(path, Math.min(low.get(path)!, low.get(child)!));
      } else if (active.has(child))
        low.set(path, Math.min(low.get(path)!, indices.get(child)!));
    }
    if (low.get(path) !== indices.get(path)) return;
    const group: string[] = [];
    do {
      const member = stack.pop()!;
      group.push(member);
      active.delete(member);
    } while (group.at(-1) !== path);
    if (group.length > 1 || graph.get(path)!.has(path))
      groups.push(group.sort());
  }
  for (const path of graph.keys()) if (!indices.has(path)) visit(path);
  return groups;
}

function localTargets(from: string, name: string) {
  const base = posix.join(posix.dirname(from), name);
  if (/\.mjs$/.test(base)) return [base, base.slice(0, -4) + ".mts"];
  if (/\.cjs$/.test(base)) return [base, base.slice(0, -4) + ".cts"];
  if (/\.jsx?$/.test(base))
    return [
      base,
      base.replace(/\.jsx?$/, ".ts"),
      base.replace(/\.jsx?$/, ".tsx"),
    ];
  if (posix.extname(base)) return [base];
  return [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].flatMap(
    (ext) => [base + ext, base + "/index" + ext],
  );
}

function unwrap(node: ts.Expression) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function directLoader(expression: ts.Expression) {
  const callee = unwrap(expression);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(callee)) return callee.text === "require";
  if (
    !ts.isPropertyAccessExpression(callee) &&
    !ts.isElementAccessExpression(callee)
  )
    return false;
  const receiver = unwrap(callee.expression);
  if (!ts.isIdentifier(receiver) || receiver.text !== "module") return false;
  if (ts.isPropertyAccessExpression(callee))
    return callee.name.text === "require";
  const key = unwrap(callee.argumentExpression);
  return ts.isStringLiteralLike(key) && key.text === "require";
}

function inspect(root: string, beforeGit?: () => void) {
  const snapshot = discover(root, undefined, { skipNestedProjects: true, beforeGit });
  const files = snapshot.files
    .filter((f) => f.analysis === "AST" && /^(src|plugins)\//.test(f.path))
    .map(({ path, sha256 }) => ({ path, sha256 }));
  const graph = new Map(files.map((f) => [f.path, new Set<string>()]));
  const details = new Map<string, GapDetail>();
  function gap(detail: GapDetail) {
    details.set(JSON.stringify(detail), detail);
    if (details.size > referenceLimit) throw Error("Gap budget");
  }
  const findings = new Map<string, Finding>();
  function report(finding: Finding) {
    findings.set(digest(JSON.stringify([version, finding])), finding);
  }
  if (!files.length) gap({ code: "NO_SOURCE" });
  for (const e of snapshot.excluded) {
    if (e.reason === "nested-project") {
      gap({ code: "NESTED_PROJECT" });
      continue;
    }
    if (
      (/^(src|plugins)(?:\/|$)/.test(e.path) &&
        !["ignored", "generated-or-reserved", "unsupported-format"].includes(
          e.reason,
        )) ||
      e.path.startsWith("redacted-")
    )
      gap({ code: "EXCLUDED_INPUT" });
  }
  let count = 0;
  const sources = new Map<string, ts.SourceFile>();
  for (const { path, sha256 } of files) {
    const bytes = read(root, path);
    if (digest(bytes) !== sha256) throw Error("Changed input");
    const file = ts.createSourceFile(
      path,
      bytes.toString(),
      ts.ScriptTarget.Latest,
      false,
    );
    sources.set(path, file);
    // Locate the inspected statement, never the untrusted target or expression.
    function importGap(code: ImportGap, site: ts.Node) {
      const { line } = file.getLineAndCharacterOfPosition(site.getStart(file));
      gap({ code, path, line: line + 1 });
    }
    function dependency(site: ts.Node, arg: ts.Node | undefined) {
      if (++count > referenceLimit) throw Error("Edge budget");
      if (!arg || !ts.isStringLiteralLike(arg) || !safeLabel(arg.text)) {
        importGap("UNKNOWN_IMPORT", site);
        return;
      }
      const name = arg.text;
      if (core.test(path)) {
        if (providers.test(name))
          report({ rule: "CORE_PROVIDER", paths: [path], dependency: name });
        if (/^next(?:\/|$)/.test(name))
          report({ rule: "CORE_NEXT", paths: [path], dependency: name });
      }
      if (plugin.test(path) && database.test(name))
        report({ rule: "PLUGIN_DATABASE", paths: [path], dependency: name });
      if (name.startsWith(".")) {
        const targets = localTargets(path, name).filter((t) => graph.has(t));
        for (const { rule, source, adviser } of advice) {
          const guarded =
            core.test(path) || (adapter.test(path) && !adviser.test(path));
          if (guarded && targets.length && source.test(targets[0]))
            report({ rule, paths: [path, targets[0]] });
        }
        if (targets.length === 1) graph.get(path)!.add(targets[0]);
        else importGap("UNRESOLVED_LOCAL_IMPORT", site);
      } else if (name.startsWith("/") || name.startsWith("file:"))
        importGap("OUT_OF_SCOPE_IMPORT", site);
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node)) dependency(node, node.moduleSpecifier);
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier)
        dependency(node, node.moduleSpecifier);
      else if (ts.isExternalModuleReference(node))
        dependency(node, node.expression);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
        dependency(node, node.argument.literal);
      else if (ts.isCallExpression(node) && directLoader(node.expression)) {
        dependency(node, node.arguments[0]);
        // Visit nested calls without treating the recognized loader as an alias.
        ts.forEachChild(node, (child) => {
          if (child !== node.expression) visit(child);
        });
        return;
      } else if (
        (ts.isIdentifier(node) && node.text === "require") ||
        (ts.isElementAccessExpression(node) && directLoader(node))
      )
        importGap("UNKNOWN_IMPORT", node);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  // A closed host prevents the compiler from reading project config, type roots or dependencies.
  const program = ts.createProgram(
    [...sources.keys()],
    { noResolve: true, noLib: true, allowJs: true, types: [] },
    {
      getSourceFile: (name) => sources.get(name),
      getDefaultLibFileName: () => "",
      writeFile: () => {
        throw Error("Read only");
      },
      getCurrentDirectory: () => "",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
      fileExists: (name) => sources.has(name),
      readFile: (name) => sources.get(name)?.text,
    },
  );
  if (program.getSyntacticDiagnostics().length) gap({ code: "SYNTAX_ERROR" });
  for (const paths of cycles(graph)) report({ rule: "IMPORT_CYCLE", paths });
  const edges = [...graph].flatMap(([from, targets]) =>
    [...targets].map((to) => ({ from, to })),
  );
  const gapDetails = [...details.values()];
  const gaps = new Set(gapDetails.map((detail) => detail.code));
  const evidence = {
    version,
    engine: snapshot.engine,
    revision: snapshot.revision,
    files,
    edges,
    gaps: [...gaps].sort(),
    gapDetails,
    findings: [...findings].map(([id, f]) => ({ id, ...f })),
  };
  return {
    status: findings.size
      ? "VIOLATED"
      : gaps.size
        ? "INCONCLUSIVE"
        : "VERIFIED",
    ...evidence,
    digest: digest(JSON.stringify(evidence)),
  };
}

export function architectureFitness(root: string, beforeGit?: () => void) {
  try {
    const result = inspect(target(root), beforeGit);
    beforeGit?.();
    return result;
  } catch (error) {
    return {
      version,
      status: "BLOCKED",
      reason: error instanceof SourceDenied ? "POLICY_DENIED" : "DISCOVERY_OR_ANALYSIS_UNAVAILABLE",
    };
  }
}
