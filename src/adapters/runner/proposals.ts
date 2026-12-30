import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  proposalDigest,
  proposalIn,
  type Proposal,
} from "../../knowledge/proposals.js";
import { safe } from "../../policies/files.js";

const name = "lesson-proposal.json";

// Kept beside the diff, outside the project. The journal gets the digest only.
export function keepProposal(directory: string, message: string | null) {
  const proposal = message === null ? null : proposalIn(message);
  if (!proposal) return null;
  try {
    writeFileSync(join(directory, name), JSON.stringify(proposal), {
      ...{ flag: "wx", mode: 0o600, flush: true },
    });
    return { digest: proposalDigest(proposal) };
  } catch {
    // A lost suggestion must not lose the result and the cost of the run.
    return null;
  }
}

// Null when the file is missing or is not what the run recorded.
export function readProposal(
  directory: string,
  expected: string,
): Proposal | null {
  try {
    const text = readFileSync(safe(directory, join(directory, name)), "utf8");
    const { when, advice } = JSON.parse(text);
    return proposalDigest({ when, advice }) === expected
      ? { when, advice }
      : null;
  } catch {
    return null;
  }
}
