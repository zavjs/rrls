import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "src", "cli.ts");

function run(args: string[]) {
  return spawnSync("npx", ["--no-install", "tsx", cli, ...args], {
    encoding: "utf8",
  });
}

describe("rrls cli", () => {
  it("prints usage on --help", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("rrls");
    expect(r.stdout).toContain("Usage:");
    for (const cmd of ["validate", "compile", "check", "explain", "diff", "schema"]) {
      expect(r.stdout).toContain(cmd);
    }
  });

  it("prints usage with no args", () => {
    const r = run([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage:");
  });

  it("prints version on --version", () => {
    const r = run(["--version"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^rrls \d/);
  });

  it("errors on unknown command", () => {
    const r = run(["bogus"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown command");
    expect(r.stderr).toContain("bogus");
  });

  it("validate on the good fixture exits 0 and says 'rules ok'", () => {
    const r = run(["validate", "examples/basic/rls"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("rules ok");
  });

  it("validate on a broken fixture exits 1 with a shape error", () => {
    const r = run(["validate", "test/fixtures/bad"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown-key");
    expect(r.stderr).toContain("missing-who");
  });
});
