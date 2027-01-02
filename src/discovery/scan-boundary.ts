import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { check, readBounded, unchangedFile } from "../policies/files.js";

const changed = "Workspace changed during recognition";
const maxPaths = 30_000 + 1; // The project root is not a directory entry.
const maxBytes = 1_048_576;

function unchangedDirectory(expected: BigIntStats, current: BigIntStats) {
  return (
    current.isDirectory() &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.mode === expected.mode &&
    current.uid === expected.uid &&
    current.size === expected.size &&
    current.mtimeNs === expected.mtimeNs &&
    current.ctimeNs === expected.ctimeNs
  );
}

// Record directories before listing them, including directories skipped when
// a nested Git marker is found. A change in membership changes their stamps.
export class ScanBoundary {
  private readonly observed = new Map<string, BigIntStats>();
  private failed = false;

  private observe(absolute: string, directory: boolean) {
    check(!this.failed, changed);
    this.failed = true;
    const previous = this.observed.get(absolute);
    check(
      previous || this.observed.size < maxPaths,
      "Recognition budget exceeded",
    );
    check(realpathSync(absolute) === absolute, changed);
    const current = lstatSync(absolute, { bigint: true });
    check(
      current.ino > 0n &&
        (directory
          ? current.isDirectory()
          : current.isFile() && current.nlink === 1n),
      changed,
    );
    if (previous)
      check(
        directory
          ? unchangedDirectory(previous, current)
          : unchangedFile(previous, current),
        changed,
      );
    else this.observed.set(absolute, current);
    this.failed = false;
    return current;
  }

  directory(absolute: string): void {
    this.observe(absolute, true);
  }

  file(absolute: string): BigIntStats {
    return this.observe(absolute, false);
  }

  read(absolute: string, expected?: BigIntStats): Buffer {
    const current = this.file(absolute);
    this.failed = true;
    check(!expected || unchangedFile(expected, current), changed);
    const data = readBounded(absolute, maxBytes, current);
    this.failed = false;
    return data;
  }

  confirm(): void {
    // A caller may have caught a read error while classifying a file.
    check(!this.failed, changed);
    for (const [absolute, expected] of this.observed)
      this.observe(absolute, expected.isDirectory());
  }
}
