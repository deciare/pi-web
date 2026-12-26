import { describe, expect, it } from "vitest";
import { HOST_IDENTITY_ELEMENT_ID, hostIdentityFromEnv, injectHostIdentity } from "./hostIdentity.js";

describe("hostIdentityFromEnv", () => {
  it("reads and trims the configured identity", () => {
    expect(hostIdentityFromEnv({ HOST_IDENTITY: "  val  " })).toBe("val");
  });

  it("treats unset, empty and whitespace as no identity", () => {
    expect(hostIdentityFromEnv({})).toBeUndefined();
    expect(hostIdentityFromEnv({ HOST_IDENTITY: "" })).toBeUndefined();
    expect(hostIdentityFromEnv({ HOST_IDENTITY: "   " })).toBeUndefined();
  });
});

describe("injectHostIdentity", () => {
  const html = "<html><head><title>PI WEB</title></head><body></body></html>";

  it("puts a data script in the head", () => {
    const injected = injectHostIdentity(html, "val");

    expect(injected).toBe(
      `<html><head><title>PI WEB</title><script id="${HOST_IDENTITY_ELEMENT_ID}" type="application/json">{"host":"val"}</script></head><body></body></html>`,
    );
  });

  it("changes nothing without an identity", () => {
    expect(injectHostIdentity(html, undefined)).toBe(html);
  });

  it("cannot be closed by the host name or read as a replacement pattern", () => {
    const injected = injectHostIdentity(html, "</script><b>$&</b>");

    expect(injected).not.toContain("</script><b>");
    expect(injected).toContain(`{"host":"\\u003c/script\\u003e\\u003cb\\u003e$\\u0026\\u003c/b\\u003e"}`);
  });
});
