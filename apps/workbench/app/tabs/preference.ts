import { useCallback, useEffect, useState } from "react";

// Only these display choices may be shared by pages on this origin.
const choices = {
  language: ["en", "pt-BR"],
  theme: ["system", "dark", "light", "contrast"],
} as const;

export function usePreference(key: keyof typeof choices) {
  const name = "squadron:" + key;
  const values: readonly string[] = choices[key];
  const [value, set] = useState(values[0]);
  useEffect(() => {
    // Another program on this port may have written here. Re-read the
    // current value rather than trusting an event payload or its order.
    const read = (event?: StorageEvent) => {
      try {
        const storage = window.localStorage;
        if (event && event.storageArea !== storage) return;
        const stored = storage.getItem(name);
        set(values.find((v) => v === stored) ?? values[0]);
      } catch {
        // When storage is disabled, keep this tab's choice.
      }
    };
    const hear = (event: StorageEvent) => {
      if (event.key === name || event.key === null) read(event);
    };
    read();
    window.addEventListener("storage", hear);
    return () => window.removeEventListener("storage", hear);
  }, [name, values]);
  const choose = useCallback(
    (next: string) => {
      if (!values.includes(next)) return;
      set(next);
      try {
        window.localStorage.setItem(name, next);
      } catch {
        /* The choice then counts for this tab only. */
      }
    },
    [name, values],
  );
  return [value, choose] as const;
}
