import type ts from "typescript";
import { compiler } from "./compiler.js";

export const sourceExt = /\.[cm]?[jt]sx?$/i;
const sensitive =
  /(?:token|secret|password|privatekey|apikey|bearer|credential|gh[pousr]_|AKIA|sk-|AIza)/i;
export const safeLabel = (text: string) =>
  /^[a-z0-9_@.$:/-]{1,120}$/i.test(text) &&
  !sensitive.test(text) &&
  !/[A-Za-z0-9_-]{48,}/.test(text) &&
  !text.includes("://");

function packageFacts(text: string) {
  try {
    const pkg = JSON.parse(text);
    return {
      dependencies: [
        ...new Set(
          ["dependencies", "devDependencies", "peerDependencies"]
            .flatMap((k) => Object.keys(pkg[k] ?? {}))
            .filter(safeLabel),
        ),
      ]
        .sort()
        .slice(0, 300),
      checks: Object.keys(pkg.scripts ?? {}).filter((k) =>
        /^(build|test|lint|typecheck)$/.test(k),
      ),
      workspace: !!pkg.workspaces,
    };
  } catch {
    return undefined;
  }
}

export function analyze(path: string, text: string) {
  const pkg = /(^|\/)package\.json$/.test(path)
    ? packageFacts(text)
    : undefined;
  const symbols = new Set<string>(),
    imports = new Set<string>(),
    contracts = new Set<string>();
  const signals = new Set<string>(),
    calls = new Set<string>();
  const routes: string[] = [],
    events: string[] = [];
  const add = (set: Set<string>, value?: string) => {
    if (set.size < 100 && value && safeLabel(value)) set.add(value);
  };
  const language = sourceExt.test(path);
  if (language) {
    const ts = compiler();
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
          add(imports, node.moduleSpecifier.text);
      }
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
        add(contracts, node.name.text);
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isEnumDeclaration(node)
      ) {
        if (node.name && ts.isIdentifier(node.name))
          add(symbols, node.name.text);
      }
      if (ts.isIdentifier(node)) {
        if (/tenant|organi[sz]ation/i.test(node.text)) signals.add("tenancy");
        if (/auth|rbac|permission|session/i.test(node.text))
          signals.add("identity");
        if (/metric|trace|logger/i.test(node.text)) signals.add("telemetry");
        if (/cron|queue|worker/i.test(node.text)) signals.add("background");
      }
      if (
        ts.isBinaryExpression(node) &&
        ts.isStringLiteral(node.right) &&
        node.right.text.startsWith("/") &&
        safeLabel(node.right.text) &&
        routes.length < 80 &&
        [
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.EqualsEqualsToken,
        ].includes(node.operatorToken.kind)
      ) {
        const key = ts.isIdentifier(node.left)
          ? node.left.text
          : ts.isPropertyAccessExpression(node.left)
            ? node.left.name.text
            : "";
        if (["url", "path", "pathname"].includes(key))
          routes.push("PATH " + node.right.text);
      }
      if (ts.isCallExpression(node)) {
        const expr = node.expression,
          arg = node.arguments[0];
        const method = ts.isIdentifier(expr)
          ? expr.text
          : ts.isPropertyAccessExpression(expr)
            ? expr.name.text
            : "";
        add(calls, method);
        if (arg && ts.isStringLiteral(arg)) {
          if (
            method === "startsWith" &&
            ts.isPropertyAccessExpression(expr) &&
            ts.isIdentifier(expr.expression) &&
            ["url", "pathname", "path"].includes(expr.expression.text) &&
            arg.text.startsWith("/") &&
            safeLabel(arg.text) &&
            routes.length < 80
          )
            routes.push("PREFIX " + arg.text);
          if (method === "require" || expr.kind === ts.SyntaxKind.ImportKeyword)
            add(imports, arg.text);
          if (
            /^(get|post|put|delete|patch|options|head)$/i.test(method) &&
            arg.text.startsWith("/") &&
            safeLabel(arg.text) &&
            routes.length < 80
          )
            routes.push(method.toUpperCase() + " " + arg.text);
          if (
            /^(emit|on|subscribe|publish)$/.test(method) &&
            safeLabel(arg.text) &&
            events.length < 80
          )
            events.push(arg.text);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  if (/(dockerfile|compose\.|terraform|k8s\/|helm\/)/i.test(path))
    signals.add("deployment");
  if (/migrations?\//i.test(path)) signals.add("migration");
  if (/(\.test\.|\.spec\.|\btests?\/)/i.test(path))
    signals.add("existing-check");
  return {
    analysis: language ? "AST" : pkg ? "PACKAGE" : "HASH_ONLY",
    confidence: language ? "STATIC_PARTIAL" : pkg ? "OBSERVED" : "UNKNOWN",
    symbols: [...symbols],
    imports: [...imports],
    calls: [...calls],
    contracts: [...contracts],
    signals: [...signals],
    routes: [...new Set(routes)],
    events: [...new Set(events)],
    ...pkg,
  };
}
