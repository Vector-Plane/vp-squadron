// Another process kept the store locked for longer than this one waits. The
// write that failed left nothing behind.
export const isBusy = (error: unknown) =>
  error instanceof Error &&
  "errcode" in error &&
  // SQLITE_BUSY and SQLITE_LOCKED, including their extended codes.
  [5, 6].includes(Number(error.errcode) & 0xff);
