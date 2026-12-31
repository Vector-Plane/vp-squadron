import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { check, safe } from "../policies/files.js";
import { markerFile } from "../recovery/inspect.js";
import {
  InterruptedWrite,
  isInterrupted,
  storageReason,
} from "./interrupted.js";
import { createUndoCopy, removeUndoCopies } from "./undo-copies.js";

const store = ".squadron/state.sqlite";
const sources = [store + "-journal", store];
const retryMs = 60000;
type Review = (copy: string, leaseEnds: number) => void;

function pending(root: string) {
  if (!existsSync(join(root, store + "-journal"))) return false;
  const db = new DatabaseSync(safe(root, store), {
    readOnly: true,
    timeout: 1000,
  });
  try {
    db.prepare("SELECT name FROM sqlite_schema LIMIT 1").get();
    return false;
  } catch (error) {
    // Any other problem belongs to the caller, who opens the journal next.
    return isInterrupted(error);
  } finally {
    db.close();
  }
}

function withFile<T>(path: string, use: (fd: number) => T) {
  const fd = openSync(path, "r");
  try {
    return use(fd);
  } finally {
    closeSync(fd);
  }
}

// SQLite takes the first damaged page for the end of its rollback journal and
// would stop halfway. Every page that a header counts was synced before the
// header, so a mismatch is damage. See sqlite.org/fileformat2.html, section 3.
function checkPages(path: string) {
  const magic = Buffer.from("d9d505f920a163d7", "hex");
  const damaged = "Damaged rollback journal";
  withFile(path, (fd) => {
    const header = Buffer.alloc(28);
    let at = 0;
    while (
      readSync(fd, header, 0, 28, at) === 28 &&
      magic.equals(header.subarray(0, 8))
    ) {
      const [count, nonce, , sector, size] = [8, 12, 16, 20, 24].map((n) =>
        header.readUInt32BE(n),
      );
      check(
        sector >= 512 && sector <= 65536 && size >= 512 && size <= 65536,
        damaged,
      );
      at += sector;
      const page = Buffer.alloc(size + 8);
      for (let n = 0; n < count; n++, at += page.length) {
        check(readSync(fd, page, 0, page.length, at) === page.length, damaged);
        let sum = nonce;
        for (let i = size - 200; i > 0; i -= 200) sum += page[4 + i];
        check(sum % 2 ** 32 === page.readUInt32BE(4 + size), damaged);
      }
      at = Math.ceil(at / sector) * sector;
    }
  });
}

// Everything a refusal depends on. A change of any of it needs a new check.
const stamp = (root: string) =>
  [...sources, "runbook/index.yaml", "runbook/events", markerFile]
    .map((name) => {
      const s = lstatSync(join(root, name), {
        bigint: true,
        throwIfNoEntry: false,
      });
      return s ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join() : "";
    })
    .join(";");

const contentOf = (root: string) =>
  sources
    .map((name) =>
      withFile(safe(root, name), (fd) => {
        const hash = createHash("sha256");
        const part = Buffer.alloc(1 << 20);
        for (let n; (n = readSync(fd, part, 0, part.length, null)) > 0;)
          hash.update(part.subarray(0, n));
        return hash.digest("hex");
      }),
    )
    .join();

// Known before the first byte is copied, so a refusal writes nothing.
function checkStorage(root: string) {
  const folder = safe(root, ".squadron");
  accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  let size = 0;
  for (const name of sources) {
    const path = safe(root, name);
    accessSync(path, constants.R_OK | constants.W_OK);
    size += lstatSync(path).size;
  }
  const { bavail, bsize } = statfsSync(folder);
  if (bavail * bsize < size + (1 << 20))
    throw new InterruptedWrite("STORAGE_FULL");
}

// The first read of a writer makes SQLite play the journal back, under an
// exclusive lock and never while a live writer holds the database. See
// sqlite.org/lockingv3.html, section 4.1.
function playBack(root: string) {
  const db = new DatabaseSync(join(root, store), { timeout: 5000 });
  try {
    db.prepare("SELECT name FROM sqlite_schema LIMIT 1").get();
  } finally {
    db.close();
  }
}

// The end of the lease that the database shows before the undo, or 0. Immutable
// makes SQLite ignore the journal. The file can hold half of a write.
function writerEnds(path: string) {
  const url = pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  try {
    const db = new DatabaseSync(url, { readOnly: true });
    try {
      const row = db.prepare("SELECT expires FROM writer WHERE id=1").get();
      return Number(row?.expires ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}

// Undo the write on a private copy first and return what was copied. Closing a
// copied file drops the SQLite locks of this process, so no transaction of it
// may be open here.
function rehearse(root: string, review: Review) {
  const copy = createUndoCopy(root);
  try {
    mkdirSync(join(copy, ".squadron"), { mode: 0o700 });
    for (const name of sources)
      copyFileSync(
        safe(root, name),
        join(copy, name),
        constants.COPYFILE_FICLONE,
      );
    const content = contentOf(copy);
    checkPages(join(copy, store + "-journal"));
    const leaseEnds = writerEnds(join(copy, store));
    playBack(copy);
    review(copy, leaseEnds);
    return content;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// A long-lived process asks again every few seconds. The same files give the
// same answer without another copy. A storage problem can end by itself.
const refusals = new Map<
  string,
  { at: string; until: number; error: InterruptedWrite }
>();

// A process that dies while it commits leaves a rollback journal that SQLite
// plays back for the next writer without asking. Every writer passes here
// first. `review` throws unless the copy holds the last complete record.
export function settleInterrupted(root: string, review: Review) {
  for (let attempt = 0; pending(root); attempt++) {
    // Other processes keep changing the files. Nothing is known about them.
    if (attempt === 3) throw new InterruptedWrite();
    const at = stamp(root);
    const known = refusals.get(root);
    if (known?.at === at && Date.now() < known.until) throw known.error;
    refusals.delete(root);
    try {
      checkStorage(root);
      removeUndoCopies(root);
      const content = rehearse(root, review);
      // Undo exactly the files that were checked.
      if (contentOf(root) === content && stamp(root) === at) playBack(root);
    } catch (cause) {
      // Another writer may have finished the same work in the meantime.
      if (stamp(root) !== at) continue;
      const reason = storageReason(cause);
      const error =
        cause instanceof InterruptedWrite
          ? cause
          : new InterruptedWrite(reason ?? "WRITE_INTERRUPTED", !reason);
      const until = error.unsafe ? Infinity : Date.now() + retryMs;
      // Free space and permissions are checked again without writing.
      if (error !== cause) refusals.set(root, { at, until, error });
      throw error;
    }
  }
}
