// SQLITE_READONLY_ROLLBACK: only a writer may undo what a dead process left.
export const isInterrupted = (error: unknown) =>
  error instanceof Error && "errcode" in error && error.errcode === 776;

const stopped = "A write stopped before it finished";
const waits = `${stopped}. Nothing was changed. `;
const again = " Then run squadron runbook reconcile.";
const messages = {
  WRITE_INTERRUPTED: `${stopped}. Run squadron runbook reconcile to return to the last complete record.`,
  WRITER_ACTIVE: `${waits}The journal still shows an active writer. Wait until it ends, usually within 30 seconds, and try again.`,
  STORAGE_FULL: `${waits}The disk of this project has no space for the private copy that checks the undo. Free space there.${again}`,
  STORAGE_DENIED: `${waits}Squadron may not read and write .squadron and the files of its journal. Check their owner and permissions.${again}`,
  STORAGE_READ_ONLY: `${waits}The disk of this project is read-only. Make it writable.${again}`,
  STORAGE_UNAVAILABLE: `${waits}The storage of this project failed while the undo was checked. Check the disk and the open file limit.${again}`,
};
const unsafely = `${stopped} and cannot be undone safely. The journal was not changed. Preserve a copy of .squadron and runbook, then compare them with a trusted copy.`;

type Reason = keyof typeof messages;

// Only a failed check makes an undo unsafe. A storage problem says nothing
// about the journal, so it keeps a reason of its own.
export class InterruptedWrite extends Error {
  constructor(
    readonly reason: Reason = "WRITE_INTERRUPTED",
    readonly unsafe = false,
  ) {
    super(unsafe ? unsafely : messages[reason]);
  }
  get answer() {
    return {
      status: "BLOCKED" as const,
      reason: this.reason,
      next: this.message,
    };
  }
}

// Null when the error is not about storage. See sqlite.org/rescode.html.
export function storageReason(error: unknown): Reason | null {
  if (!(error instanceof Error)) return null;
  if ("errcode" in error) {
    const primary = Number(error.errcode) & 0xff;
    if (primary === 13) return "STORAGE_FULL";
    if (primary === 8) return "STORAGE_READ_ONLY";
    if (primary === 3 || primary === 23) return "STORAGE_DENIED";
    // Busy, locked, out of memory, input or output, cannot open.
    return [5, 6, 7, 10, 14].includes(primary) ? "STORAGE_UNAVAILABLE" : null;
  }
  const code = "code" in error ? String(error.code) : "";
  if (code === "ENOSPC" || code === "EDQUOT") return "STORAGE_FULL";
  if (code === "EROFS") return "STORAGE_READ_ONLY";
  if (code === "EACCES" || code === "EPERM") return "STORAGE_DENIED";
  // A missing file is a finding about the project, not about the disk.
  return "syscall" in error && code !== "ENOENT" ? "STORAGE_UNAVAILABLE" : null;
}
