import { randomBytes } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { check, digest, safe } from "../policies/files.js";

export const random = () => randomBytes(32).toString("hex");

// Keys issued under the lock carry a checksum. A key without one came from an
// earlier build, which holds no lock and so may still be running. Its age
// against the last boot is then the only evidence, and it relies on the clock.
// Stop services from an earlier build before starting this one.
const seal = (seed: string) =>
  seed + digest("squadron-key/" + seed).slice(0, 8);
const sealed = (key: string) => seal(key.slice(0, 56)) === key;

// The pairing file of one foreground service. The operating system drops the
// lock when its process ends, however it ends.
export class ServiceKey {
  readonly value = seal(random().slice(0, 56));
  private readonly path: string;
  private readonly lock: DatabaseSync;
  private file?: { dev: number; ino: number };
  constructor(root: string, name: string) {
    this.path = safe(root, name);
    const file = name.replace(/\.key$/, ".lock");
    const lock = safe(root, file);
    closeSync(openSync(lock, "a", 0o600));
    this.lock = new DatabaseSync(lock, { timeout: 0 });
    try {
      this.lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      this.lock.close();
      const busy =
        (Number((error as { errcode?: unknown }).errcode) & 0xff) === 5;
      throw new Error(
        busy
          ? "This service is already running for the project."
          : "Could not use " +
              file +
              ". Confirm that no service is running for this project, then delete that file and start again.",
      );
    }
  }
  publish() {
    try {
      this.discardOrphan();
      writeFileSync(this.path, this.value, {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      this.file = lstatSync(this.path);
    } catch {
      throw new Error(
        "Could not create private pairing file. Check permissions and inspect any prior service before recovery.",
      );
    }
  }
  private discardOrphan() {
    const stat = lstatSync(this.path, { throwIfNoEntry: false });
    if (!stat) return;
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        stat.size === 64,
      "Unexpected pairing file",
    );
    const key = readFileSync(this.path, "utf8");
    const booted = Date.now() - uptime() * 1000;
    check(
      /^[a-f0-9]{64}$/.test(key) &&
        (sealed(key) || stat.mtimeMs < booted - 60_000),
      "Prior service may be running",
    );
    unlinkSync(this.path);
  }
  close() {
    try {
      const live = lstatSync(this.path);
      if (
        live.dev === this.file?.dev &&
        live.ino === this.file.ino &&
        live.size === 64 &&
        readFileSync(this.path, "utf8") === this.value
      )
        unlinkSync(this.path);
    } catch {
      /* Preserve changed or missing paths. */
    }
    if (this.lock.isOpen) this.lock.close();
  }
}
