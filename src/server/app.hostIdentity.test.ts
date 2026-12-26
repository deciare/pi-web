import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

const SHELL = "<html><head><title>PI WEB</title></head><body><pi-web-app></pi-web-app></body></html>";

let clientDist: string;

beforeEach(async () => {
  clientDist = await mkdtemp(join(tmpdir(), "pi-web-host-identity-"));
  await writeFile(join(clientDist, "index.html"), SHELL);
});

afterEach(async () => {
  delete process.env["HOST_IDENTITY"];
  await rm(clientDist, { recursive: true, force: true });
});

describe("host identity in the app shell", () => {
  it("delivers the configured host with the HTML", async () => {
    process.env["HOST_IDENTITY"] = "val";
    const app = await buildApp({ clientDist, logger: false });
    try {
      const shell = await app.inject("/");

      expect(shell.statusCode).toBe(200);
      expect(shell.body).toContain("<script id=\"pi-web-host-data\" type=\"application/json\">{\"host\":\"val\"}</script></head>");
    } finally {
      await app.close();
    }
  });

  it("delivers the shell unchanged without a host identity", async () => {
    const app = await buildApp({ clientDist, logger: false });
    try {
      const shell = await app.inject("/");

      expect(shell.body).toContain(SHELL.slice(SHELL.indexOf("<head>")));
      expect(shell.body).not.toContain("pi-web-host-data");
    } finally {
      await app.close();
    }
  });
});
