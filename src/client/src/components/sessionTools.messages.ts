import { message } from "../localization/service";

export default {
  title: message("Session tools", "Session tools dialog title and accessible name"),
  close: message("Close", "Close the session tools dialog"),
  description: message("Tools the model can use in this session. Changes apply from the next request.", "Session tools dialog explanation"),
  unavailable: message("Not loaded in this session", "A declared tool whose provider is not registered right now"),
  wanted: message("Will enable when loaded", "A tool asserted to be enabled once its provider is registered"),
  defaultOff: message("Off by default", "A tool that is not part of a fresh session's default tool selection"),
  failed: message<{ error: string }>("Could not change tools: {error}", "Tool toggle failure; error text is an unlocalized diagnostic"),
  empty: message("No tools are available in this session.", "Empty session tools list"),
};
