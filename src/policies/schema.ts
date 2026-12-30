import { Ajv, type ErrorObject, type Options } from "ajv";

export interface SchemaCheck<T> {
  (value: unknown): value is T;
  errors?: ErrorObject[] | null;
}

const compilers = new Map<boolean, Ajv>();
function compiler(unions: boolean) {
  let ajv = compilers.get(unions);
  if (!ajv) {
    ajv = create(unions);
    compilers.set(unions, ajv);
  }
  return ajv;
}
// Without the optimizer Ajv generates the same checks in about half the time.
function create(allowUnionTypes: boolean, options: Options = {}) {
  return new Ajv({
    strict: true,
    allowUnionTypes,
    code: { optimize: false },
    ...options,
  });
}

// Compiling is the largest start cost, so each schema waits for its first use.
// Callers read the file up front, so one process never mixes two versions.
// record.schema.json must not have an $id. Each record kind compiles its own
// variant here, and Ajv refuses a second schema with the same $id.
export function lazySchema<T = any>(
  schema: Record<string, unknown>,
  {
    unions = false,
    references,
  }: { unions?: boolean; references?: Record<string, object> } = {},
): SchemaCheck<T> {
  let compiled: SchemaCheck<T> | undefined;
  const test: SchemaCheck<T> = (value): value is T => {
    compiled ??= (
      references ? create(unions, { schemas: references }) : compiler(unions)
    ).compile<T>(schema);
    const accepted = compiled(value);
    test.errors = compiled.errors;
    return accepted;
  };
  return test;
}

export const errorsText = (errors?: ErrorObject[] | null) =>
  compiler(false).errorsText(errors);
