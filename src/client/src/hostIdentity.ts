/**
 * Host identity, delivered with the page so the first render already knows it.
 * See `src/server/hostIdentity.ts` for where the value comes from.
 */
export const HOST_IDENTITY_ELEMENT_ID = "pi-web-host-data";

export function readHostIdentity(document: Document): string | undefined {
  const source = document.getElementById(HOST_IDENTITY_ELEMENT_ID)?.textContent.trim();
  if (source === undefined || source === "") return undefined;
  try {
    const value: unknown = JSON.parse(source);
    if (typeof value !== "object" || value === null) return undefined;
    const host = (value as Record<string, unknown>)["host"];
    return typeof host === "string" && host.trim() !== "" ? host.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Name the host in the tab title, so two instances stay distinguishable. */
export function applyHostIdentityTitle(document: Document, identity: string | undefined): void {
  if (identity === undefined) return;
  document.title = `${document.title} [${identity}]`;
}
