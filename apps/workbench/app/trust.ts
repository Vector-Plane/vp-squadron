// Decides how long the last view may stay while the project policy cannot be
// read. Nobody knows then whether it may still be shown.
const keepMs = 60000,
  // A normal correction of the clock is smaller than this.
  backMs = 2000,
  // A longer pause between two looks means that the computer slept.
  gapMs = 5000;

export class Trust {
  private unsure = false;
  private withheld = false;
  private made = 0;
  private steady = 0;
  private wall = 0;
  private looked = this.sample();
  private timer: ReturnType<typeof setInterval> | undefined;
  private frame = 0;
  constructor(
    // Drops or shows the project data before the next frame.
    private readonly hide: (withheld: boolean) => void,
    // Covers the page for the moment in which it asks the service again.
    private readonly cover: (covered: boolean) => void,
  ) {}
  open() {
    document.addEventListener("visibilitychange", this.back);
    window.addEventListener("pageshow", this.back);
    window.addEventListener("focus", this.look);
    this.timer = setInterval(this.look, 250);
  }
  close() {
    document.removeEventListener("visibilitychange", this.back);
    window.removeEventListener("pageshow", this.back);
    window.removeEventListener("focus", this.look);
    clearInterval(this.timer);
    this.clear();
  }
  sample() {
    return { steady: performance.now(), wall: Date.now() };
  }
  // The response may beat the first timer after sleep. Check it before
  // letting it replace the board or end the wait for a fresh answer.
  current(start: typeof this.looked, made?: number) {
    const now = this.sample();
    const elapsed = now.steady - start.steady;
    const wall = now.wall - start.wall;
    if (
      elapsed < 0 ||
      wall < elapsed - backMs ||
      wall - elapsed > gapMs ||
      Math.max(wall, elapsed) >= keepMs
    ) {
      this.back();
      return false;
    }
    if (made === undefined) return true;
    const age = now.wall - made;
    return age >= -backMs && age < keepMs;
  }
  // Only a full and good view counts. `made` is the time in it.
  good(made: number) {
    this.made = made;
    this.steady = performance.now();
    this.wall = Date.now();
    this.settle();
  }
  // Any answer or failure ends the wait of a page that came back.
  failed(reason?: string) {
    if (reason === "POLICY_UNREADABLE") this.unsure = true;
    this.judge();
    this.cover(false);
    this.follow();
  }
  // For a page that shows no view, such as one without a session.
  clear() {
    this.made = 0;
    this.settle();
  }
  private settle() {
    this.unsure = false;
    cancelAnimationFrame(this.frame);
    this.cover(false);
    if (!this.withheld) return;
    this.withheld = false;
    this.hide(false);
  }
  // The steady clock stops while the computer sleeps, and the other can be
  // changed. The longer time counts. A clock that went back proves nothing.
  private old() {
    const steady = performance.now() - this.steady,
      wall = Date.now() - this.wall,
      before = this.wall - this.made;
    return (
      wall < steady - backMs ||
      before < -backMs ||
      Math.max(0, before) + Math.max(steady, wall) >= keepMs
    );
  }
  private judge() {
    if (!this.unsure || this.withheld || !this.made || !this.old()) return;
    this.withheld = true;
    this.hide(true);
  }
  // In doubt, each frame is checked before the browser paints it.
  private follow() {
    cancelAnimationFrame(this.frame);
    if (this.unsure && !this.withheld)
      this.frame = requestAnimationFrame(() => {
        this.judge();
        this.follow();
      });
  }
  private readonly back = () => {
    if (document.hidden) return;
    this.judge();
    // The policy can have changed meanwhile, so an old view waits for the
    // answer that this return asks for.
    if (this.made && !this.withheld && this.old()) this.cover(true);
  };
  private readonly look = () => {
    const { steady, wall } = this.looked;
    this.looked = this.sample();
    const slept =
      this.looked.wall - wall - (this.looked.steady - steady) > gapMs;
    if (slept) this.back();
    else this.judge();
  };
}
