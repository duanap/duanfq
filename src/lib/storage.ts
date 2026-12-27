const memory = new Map<string, string>();

export function get(key: string): string | null {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    return localStorage.getItem("mint." + key);
  } catch {
    return null;
  }
}
export function save(key: string, value: string | boolean): void {
  const text = String(value);
  memory.set(key, text);
  try {
    localStorage.setItem("mint." + key, text);
  } catch {
    /* Same-session state stays available. */
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("mint:change", { detail: key }));
}
