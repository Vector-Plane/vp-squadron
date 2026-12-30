import { continuityView } from "../domain/continuity.js";
import type { Journal } from "../storage/journal.js";
import { Maestro } from "./index.js";

// What `mission status` shows. The handoff is made from the same view, so the
// two cannot give different reasons. `sequence` is the end of the journal.
export const missionStatus = (db: Journal, mission: string) => ({
  ...new Maestro(db, mission).status(),
  sequence: db.seq,
  continuity: continuityView(db)(mission),
});
