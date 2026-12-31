// An imported journal can hold any text in a field that the product fills with
// a digest or a name. Only the expected form is shown.
const forms = {
  // A project outside Git has that word.
  revision: /^(?:[0-9a-f]{40}|[0-9a-f]{64}|UNVERSIONED)$/,
  digest: /^[0-9a-f]{64}$/,
  // One that Squadron starts, or the hand-over of a task to an editor chat.
  run: /^(?:run|chat)-[0-9a-f]{24}$/,
  // A mission, or a call that the operator named.
  name: /^[A-Za-z0-9][\w.-]{0,79}$/,
  // The plan allows longer names for its tasks and the other items it lists.
  item: /^[A-Za-z0-9][\w.-]{0,99}$/,
  // An answer that the plan offers.
  option: /^[a-z][a-z0-9-]{0,31}$/,
};
export const formed = (value: unknown, form: keyof typeof forms) =>
  typeof value === "string" && forms[form].test(value) ? value : null;

// The place in its list stands for a name that cannot be shown.
const listedAs = (form: "item" | "option") => (value: unknown, at: number) =>
  formed(value, form) ?? "#" + (at + 1);
export const itemName = listedAs("item");
export const optionName = listedAs("option");
