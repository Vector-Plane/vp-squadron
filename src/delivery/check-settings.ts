import { lazySchema } from "../policies/schema.js";

export interface ConfiguredCheck {
  id: string;
  // The first term is node, npm or a program in /usr/bin. No shell reads it.
  command: string[];
  wallMs: number;
  // For a tool that Squadron does not know: the files that define the check.
  // The owner answers for this list.
  definedBy?: string[];
}
export interface CheckSettings {
  checks: ConfiguredCheck[];
  // Installed directories of the project, mounted read-only.
  dependencies: string[];
}

const relativePath = "^[A-Za-z0-9_][\\w.-]*(?:/[A-Za-z0-9_][\\w.-]*)*$";

// The fields that the project opt-in accepts for the checks of a delivery.
export const checkProperties = {
  checks: {
    type: "array",
    minItems: 1,
    maxItems: 16,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["id", "command", "wallMs"],
      properties: {
        id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" },
        command: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "string",
            maxLength: 1000,
            pattern: "^[^\\u0000]*$",
          },
        },
        wallMs: { type: "integer", minimum: 1000, maximum: 600000 },
        definedBy: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          uniqueItems: true,
          items: { type: "string", maxLength: 200, pattern: relativePath },
        },
      },
    },
  },
  dependencies: {
    type: "array",
    maxItems: 16,
    uniqueItems: true,
    items: {
      type: "string",
      maxLength: 200,
      pattern: relativePath,
    },
  },
};
const wellFormed = lazySchema<CheckSettings>({
  type: "object",
  additionalProperties: false,
  required: ["checks", "dependencies"],
  properties: checkProperties,
});

export function checkSettings(value: unknown): CheckSettings | null {
  if (!wellFormed(value)) return null;
  const { checks, dependencies } = value;
  const unique = new Set(checks.map((c) => c.id)).size === checks.length;
  const named = checks.every((c) =>
    /^[A-Za-z0-9][\w.+-]{0,63}$/.test(c.command[0]!),
  );
  const nested = dependencies.some((inner) =>
    dependencies.some((outer) => inner.startsWith(outer + "/")),
  );
  return unique && named && !nested ? value : null;
}
