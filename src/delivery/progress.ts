import type { Graph } from "../graph/index.js";
import { deliveryAt } from "../domain/delivery.js";
import { isAgentTask } from "../domain/execution.js";
import type { DeliveryView } from "../maestro/autonomy.js";
import type { Journal } from "../storage/journal.js";
import { find, gitRefusal, grantRefusal, imported } from "./commit.js";
import { running } from "./index.js";
import { ownerSettings, type Homes } from "./prepare.js";

// The last delivery that this project prepared for the mission. One that takes
// a commit back is a separate decision of the operator, so it never counts.
function latest(db: Journal, mission: string) {
  const event = db.events.findLast(({ spec }) => {
    if (spec.action !== "DELIVERY_PREPARED") return false;
    const made = deliveryAt(spec.path, spec.record);
    return (
      made?.delivery.mission === mission && made.delivery.kind === "CHANGE"
    );
  });
  const id = event && deliveryAt(event.spec.path, event.spec.record)?.id;
  const delivery = id && !imported(db, id) ? find(db, id) : undefined;
  return id && delivery ? { id, delivery } : null;
}

function recordedPhase(db: Journal, id: string, phase: DeliveryView["phase"]) {
  const revoked =
    (phase === "PREPARED" || phase === "READY") &&
    grantRefusal(db, id) === "APPROVAL_REVOKED";
  return { id, phase: revoked ? ("REVOKED" as const) : phase };
}

// The recorded phase alone cannot say whether settings permit delivery now.
export function recordedDelivery(db: Journal, mission: string) {
  const made = latest(db, mission);
  return made ? recordedPhase(db, made.id, made.delivery.status) : null;
}

// Where the delivery of a finished mission is. Null when there is nothing to
// deliver or the project opt-in names no check.
export function deliveryProgress(
  db: Journal,
  home: Homes,
  mission: string,
): DeliveryView | null {
  const get = (key: string) =>
    db.records.get("missions/" + mission + "/" + key + ".yaml")?.spec;
  if (get("mission")?.state !== "FINISHED") return null;
  const settings = gitRefusal(db, mission) ?? ownerSettings(db, home, mission);
  const refusal = "status" in settings ? settings.reason : null;
  const made = latest(db, mission);
  if (!made) {
    const off = /^(CHECKS_NOT_CONFIGURED|PROJECT_OPT_IN_)/.test(refusal ?? "");
    return off || !(get("dag") as Graph).tasks.some(isAgentTask)
      ? null
      : { id: null, phase: "NONE", refusal };
  }
  const { id, delivery } = made;
  // A check has no external effect, so one whose process ended can start again.
  const ended = !refusal && delivery.status === "CHECKING" && !running(delivery);
  const phase = ended ? "PREPARED" : delivery.status;
  return { ...recordedPhase(db, id, phase), refusal };
}
