import type { SessionActivity, SessionStatus } from "./apiTypes.js";
import { sameRuntimeActivityPresentation } from "./sessionActivityPresentation.js";

/**
 * Whether a session has work in progress a user could stop or must wait for.
 *
 * A startup activity is excluded: the session is being opened, not worked in.
 * The exclusion can only ever remove the activity-phase reason for being
 * active, so streaming, bash, compaction, and queued prompts still count even
 * while a startup report is the latest activity.
 */
export function isSessionActive(status?: SessionStatus, activity?: SessionActivity): boolean {
  return (activity?.phase === "active" && activity.startup !== true)
    || status?.isStreaming === true
    || status?.isBashRunning === true
    || status?.isCompacting === true
    || (status?.pendingMessageCount ?? 0) > 0;
}

export interface ActivityDescriptionFields {
  phase: SessionActivity["phase"];
  label: string;
  detail?: string | undefined;
  runtimePresentation?: SessionActivity["runtimePresentation"];
  startup?: boolean | undefined;
  startupPresentation?: SessionActivity["startupPresentation"];
}

/** Same user-visible activity state; `at` only timestamps the latest report. */
export function sameActivityDescription(a: ActivityDescriptionFields | undefined, b: ActivityDescriptionFields): boolean {
  if (a === undefined) return false;
  if (a.phase !== b.phase || a.label !== b.label || a.detail !== b.detail || a.startup !== b.startup) return false;
  const ap = a.startupPresentation;
  const bp = b.startupPresentation;
  if (ap === undefined || bp === undefined) {
    if (ap !== bp) return false;
  } else if (ap.intent !== bp.intent || ap.stage !== bp.stage || ap.catalogRefreshing !== bp.catalogRefreshing) return false;
  return sameRuntimeActivityPresentation(a.runtimePresentation, b.runtimePresentation);
}
