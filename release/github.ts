// The few GitHub calls that a release needs, made by the official GitHub CLI.
// It finds its own authorization in the environment of the workflow step. This
// code never reads, receives or passes it. See authority.ts.
import { spawnSync } from "node:child_process";
import { need, tagForm } from "./authority.ts";

export interface Asset {
  name: string;
  size: number;
  digest: string | null;
  state: string;
  browser_download_url: string;
}
export interface Published {
  id: number;
  url: string;
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  immutable?: boolean;
  upload_url: string;
  assets: Asset[];
}

// The path of the package that GitHub installs on its Ubuntu runners.
const program = "/usr/bin/gh";
const uploads = "https://uploads.github.com/repos/";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function cli(args: string[], input?: string) {
  const result = spawnSync(program, args, {
    input: input ?? "",
    encoding: "utf8",
    timeout: 300000,
    maxBuffer: 64 << 20,
    env: {
      ...process.env,
      GH_HOST: "github.com",
      GH_DEBUG: "",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_PROMPT_DISABLED: "1",
      NO_COLOR: "1",
    },
  });
  return result.error ? null : result.stdout;
}

export function github() {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  need(/^[\w.-]+\/[\w.-]+$/.test(repository), "No GitHub repository");
  const found = /^gh version 2\.(\d+)\.\d+ /.exec(cli(["--version"]) ?? "");
  need(found && Number(found[1]) >= 60, "GitHub CLI 2.60 or later is needed");
  const base = "repos/" + repository;

  async function call(
    method: string,
    address: string,
    body?: { data: unknown } | { file: string },
  ) {
    const args = ["api", address, "--method", method, "--include"];
    args.push("-H", "Accept: application/vnd.github+json");
    args.push("-H", "X-GitHub-Api-Version: 2022-11-28");
    let input: string | undefined;
    if (body && "file" in body) {
      args.push("-H", "Content-Type: application/octet-stream");
      args.push("--input", body.file);
    } else if (body) {
      args.push("--input", "-");
      input = JSON.stringify(body.data);
    }
    // Only a read is repeated. A write with an unknown result is read back.
    for (let attempt = 1; ; attempt++) {
      const answer = cli(args, input) ?? "";
      const head = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n(?:[^\r\n]+\r?\n)*\r?\n/.exec(
        answer,
      );
      const status = Number(head?.[1] ?? 0);
      if (head && status < 500) {
        if (status === 404) return null;
        need(
          status >= 200 && status < 300,
          "GitHub refused " + method + " with status " + status,
        );
        const text = answer.slice(head[0].length);
        return text.trim() ? JSON.parse(text) : {};
      }
      need(method === "GET" && attempt < 4, "GitHub did not answer " + method);
      await wait(attempt * 1000);
    }
  }
  // The CLI follows a redirect. An answer about another repository is refused.
  function own(release: Published | null) {
    need(
      release === null ||
        release.url ===
          "https://api.github.com/" + base + "/releases/" + release.id,
      "GitHub answered for another repository",
    );
    return release;
  }
  const one = async (method: string, path: string, data?: object) =>
    own(await call(method, base + path, data && { data }));
  return {
    repository,
    async releases(): Promise<Published[]> {
      const all: Published[] = [];
      for (let page = 1; page <= 50; page++) {
        const rows = await call(
          "GET",
          base + "/releases?per_page=100&page=" + page,
        );
        need(Array.isArray(rows), "Unexpected list of releases");
        for (const row of rows) all.push(own(row)!);
        if (rows.length < 100) return all;
      }
      need(false, "Too many releases");
    },
    release: (id: number) => one("GET", "/releases/" + id),
    latest: () => one("GET", "/releases/latest"),
    create: (data: object) => one("POST", "/releases", data),
    edit: (id: number, data: object) => one("PATCH", "/releases/" + id, data),
    remove: (id: number) => call("DELETE", base + "/releases/" + id),
    // The commit of a tag, through the tag object when it has one.
    async commit(tag: string): Promise<string | null> {
      need(tagForm.test(tag), "Unsupported release tag");
      const ref = await call("GET", base + "/git/ref/tags/" + tag);
      if (ref?.object?.type !== "tag") return ref?.object?.sha ?? null;
      const object = await call("GET", base + "/git/tags/" + ref.object.sha);
      return object?.object?.type === "commit" ? object.object.sha : null;
    },
    // The digest that GitHub calculates is compared after every upload.
    async upload(release: Published, name: string, file: string) {
      const target = uploads + repository + "/releases/" + release.id;
      need(
        release.upload_url === target + "/assets{?name,label}",
        "Unexpected upload address",
      );
      need(/^[\w.-]{1,120}$/.test(name), "Unsupported file name");
      const asset = await call("POST", target + "/assets?name=" + name, {
        file,
      });
      need(asset?.name === name, "GitHub refused the file " + name);
    },
  };
}

const parts = (tag: string) => tag.slice(1).split(".").map(Number);
export function newer(a: string, b: string) {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i]! > y[i]!;
}
