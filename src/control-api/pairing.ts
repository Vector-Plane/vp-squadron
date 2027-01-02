import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { ServiceLock } from "../storage/service-lock.js";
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
  private readonly lock: ServiceLock;
  private file?: { dev: number; ino: number };
  constructor(root: string, name: string) {
    check(name.endsWith(".key"), "Invalid pairing file name");
    this.path = safe(root, name);
    this.lock = new ServiceLock(root, name.slice(0, -4) + ".lock");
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
    this.lock.close();
  }
}
