// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import { HOST_IDENTITY_ELEMENT_ID, applyHostIdentityTitle, readHostIdentity } from "./hostIdentity";

afterEach(() => {
  document.getElementById(HOST_IDENTITY_ELEMENT_ID)?.remove();
  document.title = "PI WEB";
});

function deliverData(value: string): void {
  const element = document.createElement("script");
  element.id = HOST_IDENTITY_ELEMENT_ID;
  element.type = "application/json";
  element.textContent = value;
  document.body.append(element);
}

describe("readHostIdentity", () => {
  it("reads the delivered identity", () => {
    deliverData(JSON.stringify({ host: "weiss" }));

    expect(readHostIdentity(document)).toBe("weiss");
  });

  it("treats a missing, malformed or empty payload as no identity", () => {
    expect(readHostIdentity(document)).toBeUndefined();

    deliverData("not json");
    expect(readHostIdentity(document)).toBeUndefined();

    deliverData(JSON.stringify({ host: "  " }));
    expect(readHostIdentity(document)).toBeUndefined();
  });
});

describe("applyHostIdentityTitle", () => {
  it("names the host after the existing title", () => {
    applyHostIdentityTitle(document, "val");

    expect(document.title).toBe("PI WEB [val]");
  });

  it("leaves the title alone without an identity", () => {
    applyHostIdentityTitle(document, undefined);

    expect(document.title).toBe("PI WEB");
  });
});
