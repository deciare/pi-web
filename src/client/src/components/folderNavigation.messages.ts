import { message } from "../localization/service";

export default {
  projects: message("Project", "Project selector label"),
  workspaces: message("Workspace", "Workspace selector label"),
  noProject: message("(no project)", "No project selected"),
  noWorkspace: message("(no workspace)", "No workspace selected"),
  ungroupedSessions: message("(no project)", "Sessions outside a registered project"),
  loading: message("Loading…", "Selector while the list loads"),
  selectProject: message("Select project", "Project selector accessible name"),
  selectWorkspace: message("Select workspace", "Workspace selector accessible name"),
};
