import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import { load, type Data } from "../domain/record.js";
import { check, safe } from "../policies/files.js";
import { heldCustody } from "../storage/quarantine.js";
import {
  contains,
  descriptor,
  hash,
  open,
  order,
  project,
  registryPath,
  slug,
  validate,
  writer,
  type Group,
  type Member,
  type Registry,
} from "./store.js";

type State = ReturnType<typeof open>;

function binding(reg: Registry, member: Member) {
  const b = reg.bindings.find((b) => b.project === member.project);
  check(b, "Bind the imported alias with workspace add before inspecting");
  return b;
}
function inspect(reg: Registry, m: Member, exporting = false) {
  const b = binding(reg, m);
  try {
    return project(b.root, b, exporting);
  } catch {
    throw Error(
      "Workspace member " +
        m.id +
        " unavailable, changed or denied. Inspect its local configuration and runbook",
    );
  }
}
function belongs(root: string, where: string) {
  if (!contains(root, where)) return false;
  safe(parse(where).root, where);
  for (let p = where; p !== root; p = dirname(p)) {
    if (
      dirname(p) === p ||
      existsSync(join(p, ".git")) ||
      existsSync(join(p, ".squadron"))
    )
      return false;
  }
  return true;
}
export function currentProject(home: string, root: string) {
  const { reg } = open(home);
  for (const group of reg.groups)
    for (const m of group.projects) {
      const b = reg.bindings.find((b) => b.project === m.project);
      if (b && belongs(b.root, resolve(root))) {
        inspect(reg, m);
        return {
          workspace: group.workspace,
          id: m.id,
          project: m.project,
          root: b.root,
        };
      }
    }
  return null;
}
function list(reg: Registry, root: string, workspace?: string) {
  const projects = reg.groups
    .filter((g) => !workspace || workspace === g.workspace)
    .flatMap((g) =>
      g.projects.map((m) => {
        const b = reg.bindings.find((b) => b.project === m.project);
        let status = "UNBOUND",
          current = false;
        if (b)
          try {
            const s = statSync(safe(parse(b.root).root, b.root), {
              bigint: true,
              throwIfNoEntry: false,
            });
            status = !s
              ? "MISSING"
              : String(s.dev) + ":" + String(s.ino) !== b.identity
                ? "CHANGED"
                : "REGISTERED";
            current = status === "REGISTERED" && belongs(b.root, resolve(root));
          } catch {
            status = "BLOCKED";
          }
        return {
          workspace: g.workspace,
          id: m.id,
          project: m.project,
          status,
          active: reg.active === m.project,
          current,
        };
      }),
    );
  const selected = (key: "active" | "current") => {
    const p = projects.find((p) => p[key]);
    return p ? { workspace: p.workspace, id: p.id, project: p.project } : null;
  };
  return {
    status: projects.length ? "REGISTERED" : "EMPTY",
    active: selected("active"),
    current: selected("current"),
    projects,
  };
}
export function portfolio(home: string, root: string) {
  try {
    return list(open(home).reg, root);
  } catch {
    return { status: "BLOCKED", active: null, current: null, projects: [] };
  }
}
function input(root: string, o: Data) {
  check(
    typeof o.file === "string" &&
      !isAbsolute(o.file) &&
      /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(yaml|yml|json)$/.test(o.file),
    "Provide a workspace YAML or JSON file in the target directory",
  );
  const p = safe(root, o.file);
  check(statSync(p).size <= 262144, "Descriptor exceeds 256 KiB");
  return load(p);
}
function addGroup(reg: Registry, incoming: Group) {
  const current = reg.groups.find((g) => g.workspace === incoming.workspace);
  if (!current) {
    reg.groups.push(incoming);
    return;
  }
  for (const m of incoming.projects) {
    const existing = current.projects.find((p) => p.id === m.id);
    if (!existing) current.projects.push(m);
    else
      check(
        existing.project === m.project,
        "Alias conflict. Reconcile both workspace descriptors",
      );
  }
  for (const l of incoming.links)
    if (!current.links.some((e) => hash(e) === hash(l))) current.links.push(l);
}
function verifiedGraph(reg: Registry, g: Group, exporting = false) {
  const views = new Map(
    g.projects.map((m) => [m.id, inspect(reg, m, exporting)]),
  );
  const proofs = new Map(
    Array.from(views, ([id, view]) => [
      id,
      new Set(view.contracts.map((c) => c.proof)),
    ]),
  );
  const links = g.links.map((e) => ({
    ...e,
    status:
      proofs.get(e.provider)!.has(e.proof) &&
      proofs.get(e.consumer)!.has(e.proof)
        ? "DOCUMENTED"
        : "STALE",
  }));
  const candidates = [];
  for (const [i, p] of g.projects.entries())
    for (const q of g.projects.slice(i + 1)) {
      const shared = [...proofs.get(p.id)!].filter((h) =>
        proofs.get(q.id)!.has(h),
      );
      if (shared.length)
        candidates.push({
          projects: [p.id, q.id],
          matches: shared.length,
          direction: "UNVERIFIED",
        });
    }
  const nodesOf = (part: "info" | "shown") =>
    g.projects.map((p) => ({ ...p, ...views.get(p.id)![part] }));
  const nodes = nodesOf("info");
  const graph = {
    workspace: g.workspace,
    nodes,
    links,
    candidates,
    totals: {
      projects: nodes.length,
      missions: nodes.reduce((n, p) => n + p.missions, 0),
      checkpoints: nodes.reduce((n, p) => n + p.checkpoints, 0),
      evidence: nodes.reduce((n, p) => n + p.evidence, 0),
      budgetedAttempts: nodes.reduce((n, p) => n + p.budgetedAttempts, 0),
      reservations: nodes.reduce((n, p) => n + p.reservations, 0),
    },
    ...order(g),
  };
  return { graph, shown: { ...graph, nodes: nodesOf("shown") } };
}
function downstream(g: Group, id: string) {
  check(
    g.projects.some((p) => p.id === id),
    "Unknown project alias",
  );
  const affected = new Set([id]);
  for (const [p] of order(g).waves)
    if (g.links.some((l) => l.consumer === p && affected.has(l.provider)))
      affected.add(p);
  return [...affected];
}
function coordinate(
  state: State,
  g: Group,
  command: string,
  o: Data,
  execute: boolean,
) {
  const mission = slug(o.mission),
    name = hash([g.workspace, mission]).slice(0, 32),
    path = "workspace/runs/" + name + ".yaml";
  const { graph, shown } = verifiedGraph(state.reg, g);
  check(
    graph.links.every((l) => l.status === "DOCUMENTED"),
    "Stale contract. Reconcile and replan",
  );
  const steps = graph.waves.flat();
  const pin = hash([
    g,
    graph.nodes,
    g.projects.map((m) => binding(state.reg, m)),
  ]);
  const before = state.records.get(path)?.spec;
  type Receipt = { id: string; head: string; decision: string };
  const completed: Receipt[] = before?.completed ?? [];
  check(
    !before ||
      (before.pin === pin &&
        before.workspace === g.workspace &&
        before.mission === mission &&
        hash(before.steps) === hash(steps) &&
        Array.isArray(completed) &&
        completed.length <= steps.length &&
        completed.every(
          (c, i) =>
            c.id === steps[i] &&
            c.head === graph.nodes.find((n) => n.id === c.id)?.head,
        )),
    "Checkpoint or scoped inputs changed. Inspect and plan a new mission ID",
  );
  const checkpoint = (status: string) => ({
    workspace: g.workspace,
    mission,
    steps,
    pin,
    completed: [...completed],
    status,
    effect: "READ_ONLY_JOURNALS",
  });
  const plan = command === "workspace plan";
  check(plan || before, "Run workspace plan --mission NAME --execute first");
  if (!execute) return { ...checkpoint("DRY_RUN"), graph: shown };
  if (completed.length === steps.length || (plan && before)) return before;
  check(
    plan || command === "workspace resume" || !completed.length,
    "Use workspace resume to continue a checkpoint",
  );
  return writer(state, (write) => {
    const save = (status: string) => {
      const record = checkpoint(status);
      write(path, "run-" + name, record, "FEDERATION_" + status);
      return record;
    };
    if (plan) return save("PLANNED");
    for (const id of steps.slice(completed.length)) {
      const view = inspect(
        state.reg,
        g.projects.find((m) => m.id === id)!,
      );
      check(
        hash({ id, project: view.binding.project, ...view.info }) ===
          hash(graph.nodes.find((n) => n.id === id)),
        "Project changed during inspection. Replan before continuing",
      );
      completed.push({ id, head: view.info.head, decision: view.decision });
      const final = completed.length === steps.length;
      const result = save(final ? "OBSERVED" : "PAUSED");
      if (o.step || final) return result;
    }
  });
}

export async function workspace(
  command: string,
  o: Data,
  root: string,
  home: string,
) {
  const state = open(home),
    { reg } = state,
    before = hash(reg);
  const execute = o.execute === true && !o.dry && !o["dry-run"];
  const workspace = slug(o.workspace ?? "local");
  const group = reg.groups.find((g) => g.workspace === workspace);
  const id = o.id === undefined ? undefined : slug(o.id);
  const member = group?.projects.find((m) => m.id === id);
  const action = command.split(" ")[1];
  const save = (result: Data) => {
    validate(reg, home);
    const changed = hash(reg) !== before;
    if (execute && changed)
      writer(state, (write) =>
        write(
          registryPath,
          "registry",
          reg,
          "WORKSPACE_" + action.toUpperCase(),
        ),
      );
    return {
      status: !execute ? "DRY_RUN" : changed ? "RECORDED" : "UNCHANGED",
      ...result,
    };
  };
  if (command === "workspace list") return list(reg, root, o.workspace);
  if (command === "workspace reconcile") {
    if (execute && state.seq) writer(state, () => undefined);
    const summary = list(reg, root, o.workspace);
    for (const p of summary.projects)
      if (p.status === "REGISTERED") {
        try {
          inspect(reg, p);
          p.status = "INSPECTED";
        } catch {
          p.status = "BLOCKED";
        }
      }
    return {
      ...summary,
      projection: execute && state.seq ? "RECONCILED" : "NOT_CHANGED",
    };
  }
  if (command === "workspace import") {
    const incoming = descriptor(input(root, o));
    check(
      !o.workspace || workspace === incoming.workspace,
      "Descriptor belongs to another workspace",
    );
    addGroup(reg, incoming);
    return save({
      workspace: incoming.workspace,
      projects: incoming.projects,
      links: incoming.links.length,
      bindingsCreated: 0,
    });
  }
  if (command === "workspace add") {
    check(
      o.target,
      "Supply an explicit --target to register an adopted project",
    );
    check(
      existsSync(safe(root, ".squadron/state.sqlite")),
      "Initialize or restore the target before registering it",
    );
    const { binding: b, shown } = project(root);
    const alias = id ?? b.project;
    const existing = reg.bindings.find((p) => p.project === b.project);
    check(
      !existing || hash(existing) === hash(b),
      "Project already bound or moved. Inspect and unregister before re-binding",
    );
    addGroup(reg, {
      workspace,
      projects: [{ id: alias, project: b.project }],
      links: [],
    });
    if (!existing) reg.bindings.push(b);
    return save({
      workspace,
      id: alias,
      project: b.project,
      ...shown,
      ...heldCustody(root),
    });
  }
  check(
    group && group.projects.length,
    "No registered projects in this workspace",
  );
  if (
    command === "workspace select" ||
    command === "workspace inspect" ||
    command === "workspace remove"
  ) {
    check(member, "Provide --id for an existing project alias");
    if (command === "workspace remove") {
      reg.bindings = reg.bindings.filter((b) => b.project !== member.project);
      group.projects = group.projects.filter((p) => p !== member);
      group.links = group.links.filter(
        (e) => e.provider !== id && e.consumer !== id,
      );
      if (reg.active === member.project) reg.active = null;
      if (!group.projects.length)
        reg.groups = reg.groups.filter((g) => g !== group);
      return save({ workspace, id, filesRemoved: 0 });
    }
    const view = inspect(reg, member);
    if (command === "workspace inspect")
      return {
        workspace,
        ...member,
        ...view.shown,
        contracts: view.contracts.length,
      };
    reg.active = member.project;
    return save({ workspace, ...member });
  }
  if (command === "workspace link") {
    const request = input(root, o);
    check(
      request &&
        Object.keys(request).sort().join(",") ===
          "consumer,contract,provider" &&
        typeof request.contract === "string",
      "Expected provider, consumer and contract ID",
    );
    const provider = slug(request.provider),
      consumer = slug(request.consumer);
    const get = (id: string) => {
      const p = group.projects.find((p) => p.id === id);
      check(p, "Unregistered endpoint");
      return inspect(reg, p).contracts.find((c) => c.id === request.contract)
        ?.proof;
    };
    const proof = get(provider);
    check(
      proof && get(consumer) === proof,
      "Missing or incompatible contract records",
    );
    addGroup(reg, {
      workspace,
      projects: [],
      links: [{ provider, consumer, proof }],
    });
    return save({ workspace, provider, consumer, proof });
  }
  if (command === "workspace export") {
    const { graph } = verifiedGraph(reg, group, true);
    check(
      graph.links.every((l) => l.status === "DOCUMENTED"),
      "Stale contract link",
    );
    const result = {
      kind: "WorkspaceDescriptor",
      version: 1,
      group,
      digest: hash(group),
    };
    descriptor(result);
    return execute
      ? result
      : {
          status: "DRY_RUN",
          workspace,
          projects: group.projects.length,
          links: group.links.length,
          digest: result.digest,
        };
  }
  if (command === "workspace graph") return verifiedGraph(reg, group).shown;
  if (command === "workspace impact") {
    const { graph } = verifiedGraph(reg, group);
    return {
      workspace,
      potential: downstream(group, slug(id)),
      stale: graph.links.filter((e) => e.status === "STALE").length,
      unknown: "Undocumented and external relationships",
    };
  }
  check(
    ["workspace plan", "workspace run", "workspace resume"].includes(command),
    "Unknown workspace action",
  );
  return coordinate(state, group, command, o, execute);
}
