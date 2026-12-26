import { applyHostIdentityTitle, readHostIdentity } from "./hostIdentity";
import { beginThemeStartup, showStartupFailure } from "./themeStartup";

applyHostIdentityTitle(document, readHostIdentity(document));
beginThemeStartup();
void import("./main").catch((error: unknown) => {
  console.error("PI WEB startup failed", error);
  showStartupFailure();
});
