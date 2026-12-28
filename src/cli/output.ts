// JSON.stringify already escapes C0. Escape the remaining terminal controls
// on the wire without changing the value decoded by machine consumers.
export function jsonOutput(value: unknown) {
  return JSON.stringify(value, null, 2).replace(
    /[\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/gu,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function diagnostic(error: unknown) {
  if (!(error instanceof Error)) return "Operation failed";
  if (error instanceof SyntaxError)
    return "Invalid data. Check the input format.";
  if ("path" in error || "dest" in error)
    return "File operation failed. Check the target and permissions.";
  if (
    error.message.length > 512 ||
    /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(error.message)
  )
    return "Operation failed. Check inputs and local diagnostics.";
  return error.message;
}
