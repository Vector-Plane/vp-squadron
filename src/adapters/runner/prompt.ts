import type { Data } from "../../domain/record.js";
import {
  renderContext,
  renderLessons,
  type Selection,
} from "../../knowledge/context.js";
import { proposalRequest } from "../../knowledge/proposals.js";
import type { OptIn } from "./opt-in.js";

// The whole input of a call. The measure before a call uses it as well, so
// every part that a call adds belongs here.
export const assemblePrompt = (
  { context: allowed }: OptIn,
  text: string,
  selection: Selection | null,
  lessons: readonly Data[] = [],
  // What was recorded about the mission, already in its final form.
  summary = "",
) =>
  text +
  (selection ? renderContext(selection) : "") +
  renderLessons(lessons) +
  summary +
  (allowed.proposals ? proposalRequest : "");
