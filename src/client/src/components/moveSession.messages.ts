import { message } from "../localization/service";

export default {
  title: message("Move session", "Move session dialog title"),
  lead: message("Choose where this session should move to. Its transcript, name and settings move with it.", "Move session dialog explanation"),
  currentTarget: message("Current location", "Label on the workspace the session already belongs to"),
  loadingTargets: message("Loading workspaces…", "Move session dialog while workspace lists load"),
  noTargets: message("There is nowhere else to move this session.", "Move session dialog when no other target exists"),
  moving: message("Moving…", "Move session dialog in-flight state"),
  cancel: message("Cancel", "Close the move session dialog"),
  close: message("Close", "Dismiss the move session dialog after a failure"),
  targetTitle: message<{ project: string }>("Move to {project}", "Move session dialog project target tooltip; project is a registered project name"),
  workspaceTargetTitle: message<{ project: string; workspace: string }>("Move to {workspace} in {project}", "Move session dialog workspace target tooltip; workspace is a worktree label"),
  moveError: message<{ error: string }>("The session could not be moved: {error}", "Move session dialog failure; error is the daemon's message and is not translated"),
};
