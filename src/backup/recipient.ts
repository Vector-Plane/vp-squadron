import {
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
} from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { privateDirectory } from "../config/local.js";
import { check, outsideProjects, safe } from "../policies/files.js";
import { fingerprint, publicKey, rawPublic } from "./seal.js";

const recipientFile = "recovery-recipient.json";
const keyBytes = 4096;

export const inside = (parent: string, path: string) => {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};

// A key pasted where a path belongs must never reach a message or a file name.
function keyPath(value: unknown, option: string) {
  check(
    typeof value === "string" &&
      value.trim() &&
      value.length <= 4096 &&
      !/[\p{Cc}]|PRIVATE KEY/u.test(value),
    `Use ${option} with the path of a key file`,
  );
  return resolve(value);
}

function readPrivateFile(path: string, unavailable: string, links = 1) {
  let fd: number;
  try {
    safe(parse(path).root, dirname(path));
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    throw Error(unavailable);
  }
  try {
    const stat = fstatSync(fd);
    check(
      stat.isFile() &&
        stat.nlink <= links &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        stat.size <= keyBytes,
      "Key files must be regular, owner-only (0600) and without links",
    );
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Every failure is reported without the parser's text, the path or the bytes.
export function readIdentity(value: unknown): KeyObject {
  const data = readPrivateFile(
    keyPath(value, "--identity"),
    "Recovery key file unavailable. Links are refused",
  );
  let key: KeyObject | undefined;
  try {
    key = createPrivateKey(data);
  } catch {
    // Reported below together with keys of another type.
  }
  check(
    key?.asymmetricKeyType === "x25519",
    "Recovery key file is not an unencrypted X25519 private key",
  );
  return key;
}

const recipientText = (key: KeyObject, createdAt: string) =>
  JSON.stringify({
    version: 1,
    algorithm: "X25519",
    publicKey: rawPublic(key).toString("base64url"),
    fingerprint: fingerprint(key),
    createdAt,
  }) + "\n";

export function readRecipient(config: string): KeyObject {
  const file = join(privateDirectory(config), recipientFile);
  check(
    existsSync(file),
    "No recovery recipient. Review squadron backup key create",
  );
  // A publication stopped before it removed its draft leaves two links.
  const text = readPrivateFile(
    file,
    "Recovery recipient unavailable",
    2,
  ).toString("utf8");
  try {
    const v = JSON.parse(text);
    const key = publicKey(Buffer.from(String(v.publicKey), "base64url"));
    if (text === recipientText(key, String(v.createdAt))) return key;
  } catch {
    // Reported below without the parser's text.
  }
  throw Error("Invalid recovery recipient. Preserve it and review");
}

export function persistFolder(folder: string) {
  const fd = openSync(folder, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function nearest(path: string): string {
  return existsSync(path) ? path : nearest(dirname(path));
}

interface Places {
  config: string;
  data: string;
  reserved: string[];
}

function destination(value: unknown, places: Places) {
  const file = keyPath(value, "--output");
  const folder = dirname(file);
  safe(parse(file).root, file);
  check(
    existsSync(folder) && !existsSync(file),
    "Use --output with a new file in an existing directory",
  );
  check(
    ![places.config, places.data, ...places.reserved].some((parent) =>
      inside(parent, file),
    ),
    "Keep the recovery key outside the Squadron directories",
  );
  outsideProjects(folder);
  const stat = statSync(folder);
  check(
    stat.uid === process.getuid?.() && !(stat.mode & 0o022),
    "Use a directory that only you can write to",
  );
  return file;
}

// Linking a complete file fails if another creation published first.
function publishRecipient(config: string, text: string) {
  const target = join(privateDirectory(config, true), recipientFile);
  const draft = target + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(draft, text, { flag: "wx", mode: 0o600, flush: true });
    linkSync(draft, target);
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
  return draft;
}

// The private file is durable and readable again before the public half is
// published. The reverse order could seal backups that nobody can open.
function writePair(file: string, config: string, createdAt: string) {
  const pair = generateKeyPairSync("x25519");
  writeFileSync(
    file,
    pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  const unused = `The recipient was not recorded, so this new key opens no backup. Delete the unused file ${file}`;
  const mark = fingerprint(pair.publicKey);
  try {
    persistFolder(dirname(file));
    check(fingerprint(readIdentity(file)) === mark, "Changed key file");
  } catch (error) {
    throw Error(
      "The key file could not be kept private and read back. FAT and exFAT drives cannot store owner-only permissions. " +
        unused,
      { cause: error },
    );
  }
  let draft: string;
  try {
    draft = publishRecipient(config, recipientText(pair.publicKey, createdAt));
  } catch (error) {
    const lost = (error as NodeJS.ErrnoException).code === "EEXIST";
    throw Error(
      (lost ? "Another recovery recipient was recorded first. " : "") + unused,
      { cause: error },
    );
  }
  // From here the key is in use. No failure may suggest deleting it.
  try {
    unlinkSync(draft);
    persistFolder(config);
  } catch (error) {
    throw Error(
      "The recipient was recorded and needs this key file. Keep it. The configuration directory could not be cleaned or flushed",
      { cause: error },
    );
  }
  return mark;
}

export function createRecoveryKey(
  o: { output?: unknown; execute?: unknown; dry?: unknown },
  places: Places,
) {
  check(process.getuid, "Recovery keys require a POSIX host");
  const file = destination(o.output, places);
  check(
    !lstatSync(join(privateDirectory(places.config), recipientFile), {
      throwIfNoEntry: false,
    }),
    "A recovery recipient already exists. Key rotation is not supported",
  );
  const sameDevice =
    statSync(dirname(file)).dev === statSync(nearest(places.data)).dev;
  const info = {
    algorithm: "X25519",
    sameDevice,
    next:
      (sameDevice ? "This file is on the same disk as the backups. " : "") +
      "Keep the private key in a password manager and in one offline copy, then remove it from this machine. Without a copy, sealed backups cannot be opened.",
  };
  if (!o.execute || o.dry) return { ...info, status: "PREVIEW" };
  const recipient = writePair(file, places.config, new Date().toISOString());
  return { ...info, status: "CREATED", recipient };
}
