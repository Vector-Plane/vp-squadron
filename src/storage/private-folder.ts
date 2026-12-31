import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { safe } from "../policies/files.js";

const text = `# Written by Squadron. This folder holds the local journal and pairing keys.
# Ignore untracked files by default. Squadron never changes this file again.
*
`;

// A hard link publishes the complete file only if the name is still free.
// Preserve every existing entry, even an empty file or a dangling link.
export function hideFromGit(root: string, create: boolean) {
  const dir = safe(root, ".squadron");
  try {
    if (lstatSync(join(dir, ".gitignore"), { throwIfNoEntry: false })) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const directory = openSync(
      dir,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      // Keep both names bound to the same owner directory on Linux.
      const base =
        process.platform === "linux" ? "/proc/self/fd/" + directory : dir;
      const tmp = join(base, ".ignore-" + randomUUID());
      const fd = openSync(tmp, "wx", 0o600);
      try {
        try {
          writeFileSync(fd, text);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        try {
          linkSync(tmp, join(base, ".gitignore"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      } finally {
        unlinkSync(tmp);
      }
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } catch (error) {
    // Abort initialization if the default cannot be installed. Existing
    // journals remain readable and Doctor can report missing protection.
    if (create) throw error;
  }
}
