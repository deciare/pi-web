import { message } from "./localization/service";

export default {
  fallbackTitle: message("PI WEB", "Title for a browser notification when the session has no name"),
  backgroundUnreadBody: message("A session finished in the background.", "OS notification body for an unread background session"),
  foregroundUnreadBody: message("The open session finished while this window was in the background.", "OS notification body for an unread selected session when its window is hidden or unfocused"),
  needsInputBody: message("Needs your input.", "OS notification body when a session requires human intervention"),
  extensionDialogBody: message<{ title: string }>("Waiting for your answer: {title}", "OS notification body for a pending extension dialog; the dialog title stays raw"),
  permissionPrompt: message("Allow browser notifications so PI WEB can alert you when a session needs you.", "In-app prompt shown when notifications are enabled but this browser has not granted permission"),
  permissionDenied: message("Notifications are blocked for PI WEB in this browser's site settings.", "Advice shown when the browser has denied the notifications permission"),
  permissionAllow: message("Allow", "Action label for the in-app notification permission prompt"),
};
