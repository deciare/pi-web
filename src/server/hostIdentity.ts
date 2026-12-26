/**
 * Host identity names the machine this deployment runs on, for workspaces that
 * are shared between machines (two hosts, one synced data directory). The
 * browser needs it to tell the instances apart — in the tab title and in the
 * navigation banner — so the HTML entry point carries it as a data script
 * rather than a second request.
 *
 * The variable is deliberately unprefixed and is not a configuration key:
 * PI WEB configuration is synced between hosts, and a name in it would be the
 * same on both.
 */
export const HOST_IDENTITY_ELEMENT_ID = "pi-web-host-data";

export interface PiWebHostIdentity {
  host: string;
}

/** The configured identity, or undefined when unset, empty or whitespace. */
export function hostIdentityFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env["HOST_IDENTITY"];
  if (typeof raw !== "string") return undefined;
  const identity = raw.trim();
  return identity === "" ? undefined : identity;
}

/** Script-safe JSON: a host name must not be able to close its data element. */
function serializeHostIdentity(identity: string): string {
  return JSON.stringify({ host: identity } satisfies PiWebHostIdentity)
    .replace(/[<>&\u2028\u2029]/gu, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Add the data script the browser reads at startup; no identity, no change. */
export function injectHostIdentity(html: string, identity: string | undefined): string {
  if (identity === undefined) return html;
  // A function replacement keeps `$` sequences in a host name literal.
  return html.replace("</head>", () =>
    `<script id="${HOST_IDENTITY_ELEMENT_ID}" type="application/json">${serializeHostIdentity(identity)}</script></head>`);
}
