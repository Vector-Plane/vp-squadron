import { currentSettings, rawHash } from "../../config/local.js";
import { limits } from "../../profiles/index.js";
import { bindProfile } from "../../profiles/limits.js";
import { check } from "../../policies/files.js";
import { reader } from "./observation.js";

// A large journal takes seconds to open. A separate process keeps the keyboard
// and signals responsive and, unlike a thread, can be ended in the middle of a
// read. Local restrictions apply as in the parent.
const { root, pin, owner } = JSON.parse(process.argv[2]) as {
  root: string;
  owner: string;
  pin: string | null;
};
const settings = currentSettings();
bindProfile(() => {
  check(rawHash() === pin, "Configuration changed");
  return settings ? limits(settings) : null;
});
check(
  typeof owner === "string" && owner.length > 0,
  "Missing journal identity",
);
const read = reader(root, owner);
process.on("message", ({ after }: { after: number | null }) => {
  const start = performance.now();
  const reading = read(after);
  process.send!({ reading, ms: performance.now() - start });
});
process.on("disconnect", () => process.exit());
