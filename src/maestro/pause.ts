import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";

// The pause file of one mission, as seen by one execution.
export class PauseSignal {
  // A request seen before the lease could only address an earlier executor.
  // An explicit resume supersedes it. Any other request still stops this one.
  private readonly superseded: string | undefined;
  constructor(
    private readonly flag: string,
    resume: boolean,
  ) {
    this.superseded = resume ? this.request() : undefined;
  }
  // Rewriting or replacing the file makes a new request.
  private request() {
    const file = lstatSync(this.flag, { bigint: true, throwIfNoEntry: false });
    return file && file.ino + ":" + file.ctimeNs;
  }
  pending() {
    const request = this.request();
    return request !== undefined && request !== this.superseded;
  }
  dropSuperseded() {
    if (this.superseded && this.request() === this.superseded) this.clear();
  }
  // Once admitted, every file on disk addresses this execution.
  present() {
    return existsSync(this.flag);
  }
  // The operator accepts that a cancelled call can leave an unknown cost. An
  // earlier build reads the same file as an ordinary pause.
  cancelled() {
    return this.present() && readFileSync(this.flag, "utf8") === "cancel";
  }
  clear() {
    unlinkSync(this.flag);
  }
}
