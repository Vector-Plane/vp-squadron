import { firstFlutter } from "../resolver/local.js";
import { dirname } from "node:path";
import { readFileSync } from "node:fs";
import { digest, safe } from "../policies/files.js";
import type { Intent, Blueprint } from "./catalog.js";

export function toolchain(blueprint: Blueprint) {
  const observed: Record<string, string> = {};
  let evidence = "not observed";
  if (blueprint.workload === "flutter") {
    // Compare the first executable candidate. Never launch a target supplied wrapper.
    try {
      const candidate = firstFlutter();
      if (!candidate) throw Error("Flutter absent");
      const bin = dirname(candidate);
      const file = safe(bin, "cache/flutter.version.json");
      const bytes = readFileSync(file);
      const report = JSON.parse(bytes.toString());
      if (
        report.repositoryUrl === "https://github.com/flutter/flutter.git" &&
        report.channel === "stable" &&
        /^\d+\.\d+\.\d+$/.test(report.frameworkVersion) &&
        /^\d+\.\d+\.\d+$/.test(report.dartSdkVersion)
      ) {
        observed.flutter = report.frameworkVersion;
        observed.dart = report.dartSdkVersion;
        evidence = "Flutter SDK cache metadata " + digest(bytes);
      }
    } catch {
      /* Missing or invalid metadata leaves an unresolved requirement. */
    }
  } else {
    observed.node = process.versions.node;
    evidence = "Node process and adjacent npm manifest";
    try {
      const prefix = dirname(dirname(process.execPath));
      const file = safe(prefix, "lib/node_modules/npm/package.json");
      const npm = JSON.parse(readFileSync(file, "utf8"));
      if (npm.name === "npm" && /^\d+\.\d+\.\d+$/.test(npm.version))
        observed.npm = npm.version;
    } catch {
      /* Unknown installation layout is a material gap. */
    }
  }
  const missing = Object.keys(blueprint.versions).filter(
    (tool) => observed[tool] !== blueprint.versions[tool],
  );
  return { observed, evidence, missing };
}
export function design(b: Blueprint, v: Intent) {
  const app = b.workload === "flutter",
    web = b.workload === "web-api",
    chosen = b.architecture;
  const priorities = v.priorities ?? [];
  const client = app ? "Flutter view" : web ? "Browser" : "Terminal";
  const service = app
    ? "Flutter application"
    : web
      ? "Node HTTP server"
      : "Local Node process";
  const runtime = app
    ? "Static web hosting after approval"
    : "Local workstation";
  const alternatives = [
    {
      style: "client-server",
      fit: web,
      tradeoff:
        "Browser and API in one deployment keep same-origin calls simple. Scaling and updates remain coupled.",
    },
    {
      style: "feature-modules",
      fit: app,
      tradeoff:
        "A view first. Introduce a data layer when persistent state appears. Flutter web requires a browser bundle.",
    },
    {
      style: "cli",
      fit: !web && !app,
      tradeoff:
        "No listener or network boundary. Limited to command line users.",
    },
    {
      style: "services",
      fit: false,
      tradeoff:
        "Deployment isolation and independent scaling require service ownership, network security and a consistency plan.",
    },
    {
      style: "serverless",
      fit: false,
      tradeoff:
        "Managed scaling needs a chosen platform, latency budget and cost policy.",
    },
  ];
  return {
    requirements: {
      purpose: v.intent,
      stakeholders: v.users,
      stories: v.features,
      constraints: v.constraints,
      acceptance: v.acceptance,
      team: v.team ?? "Unconfirmed",
      priorities,
      nonFunctional: {
        performance: "Measure cold start and latency before specifying SLOs",
        security: "No credentials or privileged operations",
        privacy: "No user data",
        maintainability: "Pin runtime and lockfile",
        accessibility:
          app || web
            ? "Review keyboard and assistive navigation"
            : "Text and JSON output",
        reliability: "Verify startup and error handling",
        residency: "Local only pending deployment review",
        cost: "No managed resources",
        observability: web
          ? "Structured timing and health probes"
          : "Process diagnostics",
      },
    },
    architecture: {
      chosen,
      options: alternatives,
      drivers: [v.workload, ...v.constraints, ...priorities],
      rationale:
        "Smallest registered deployment for the requested workload. Re-evaluate when persistence, authentication, integrations or workload targets are specified.",
      views: {
        context: { users: v.users, product: v.name },
        container: [client, service],
        components: b.templates.map((t) => t.path),
        deployment: [runtime],
      },
      view: "target",
    },
    constitution: {
      principles: [
        "Keep product behavior separate from infrastructure",
        "Review each dependency and lock change",
      ],
      constraints: v.constraints,
      security:
        "Externalize sensitive values. Add identity and access policy before processing user data.",
      testing:
        "Use an independent sibling HTTP harness and separate non-HTTP observations.",
      modules: web
        ? "Static assets in public. Server owns HTTP validation."
        : "Separate the entry point from future domain modules.",
      contracts: web
        ? ["GET /health", "GET /ready"]
        : app
          ? ["Web bootstrap"]
          : ["--help", "--version"],
      data: "No persistent state. A storage ADR must precede migrations.",
      errors: web
        ? "Redacted JSON diagnostics and scoped correlation IDs"
        : "No raw input in diagnostics",
      configuration: web
        ? "Validated local port"
        : "No external service configuration",
      build: b.commands,
      deployment: runtime,
      documentation:
        "Keep setup, boundaries and acceptance in the product guide and runbook.",
    },
  };
}
