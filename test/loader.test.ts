import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRules, formatDiagnostic } from "../src/loader.js";
import type { Diagnostic } from "../src/types.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rrls-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, body: string): void {
  writeFileSync(join(dir, name), body);
}

function errorsOf(ds: Diagnostic[]): Diagnostic[] {
  return ds.filter((d) => d.severity === "error");
}

function codesAt(ds: Diagnostic[], line: number): string[] {
  return ds.filter((d) => d.pos.line === line).map((d) => d.code);
}

describe("loader: good fixture", () => {
  it("loads the example rls/ directory with no diagnostics", () => {
    const { config, relations, resources, diagnostics } = loadRules(
      "examples/basic/rls"
    );
    expect(diagnostics).toEqual([]);
    expect(config?.identity).toBe("current_setting('app.user_id', true)::uuid");
    expect(config?.schema).toBe("public");
    expect(relations.map((r) => r.name)).toEqual([
      "member_of",
      "admin_of",
      "folder_member",
      "shared_with_me",
    ]);
    expect(relations[0]!.parameters).toEqual(["org"]);
    expect(relations[3]!.parameters).toEqual([]);
    expect(resources).toHaveLength(1);
    expect(resources[0]!.tables.map((t) => t.name)).toEqual(["invoices"]);
  });
});

describe("loader: action normalisation", () => {
  it("turns a string action into one branch with only 'who'", () => {
    write(
      "a.rls.yaml",
      [
        "orders:",
        "  read: member_of(org_id)",
        "",
      ].join("\n")
    );
    const { resources, diagnostics } = loadRules(dir);
    expect(diagnostics).toEqual([]);
    const branches = resources[0]!.tables[0]!.actions.read!;
    expect(branches).toHaveLength(1);
    expect(branches[0]!.who?.text).toBe("member_of(org_id)");
    expect(branches[0]!.while).toBeUndefined();
  });

  it("turns a list action into multiple branches", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",
        "  update:",
        "    - who: created_by = me",
        "      while: status = 'draft'",
        "      stays: status in ('draft', 'sent')",
        "    - who: admin_of(org_id)",
        "",
      ].join("\n")
    );
    const { resources, diagnostics } = loadRules(dir);
    expect(diagnostics).toEqual([]);
    const branches = resources[0]!.tables[0]!.actions.update!;
    expect(branches).toHaveLength(2);
    expect(branches[0]!.who?.text).toBe("created_by = me");
    expect(branches[0]!.while?.text).toBe("status = 'draft'");
    expect(branches[0]!.stays?.text).toBe("status in ('draft', 'sent')");
    expect(branches[1]!.who?.text).toBe("admin_of(org_id)");
  });

  it("reads the set map on create", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",
        "  create:",
        "    who: member_of(org_id)",
        "    set: { created_by: me }",
        "",
      ].join("\n")
    );
    const { resources, diagnostics } = loadRules(dir);
    expect(diagnostics).toEqual([]);
    const branch = resources[0]!.tables[0]!.actions.create![0]!;
    expect(branch.set?.entries).toEqual([
      expect.objectContaining({ column: "created_by", value: "me" }),
    ]);
  });
});

describe("loader: positions", () => {
  it("points every branch at its map in the source file", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",       // line 1
        "  update:",        // line 2
        "    - who: created_by = me", // line 3
        "      while: status = 'draft'", // line 4
        "",
      ].join("\n")
    );
    const { resources } = loadRules(dir);
    const branch = resources[0]!.tables[0]!.actions.update![0]!;
    expect(branch.pos.line).toBe(3);
    expect(branch.who!.pos.line).toBe(3);
    expect(branch.while!.pos.line).toBe(4);
  });
});

describe("loader: shape diagnostics", () => {
  it("flags an unknown branch key with a hint", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                   // 1
        "  update:",                   // 2
        "    who: created_by = me",    // 3
        "    wile: status = 'draft'",  // 4  <- typo
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const errs = errorsOf(diagnostics);
    const unknown = errs.find((d) => d.code === "unknown-key");
    expect(unknown, "unknown-key should fire").toBeDefined();
    expect(unknown!.message).toContain("'wile'");
    expect(unknown!.pos.line).toBe(4);
    expect(unknown!.pos.column).toBe(5);
    expect(unknown!.hint).toContain("while");
  });

  it("flags stays given as a list", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                   // 1
        "  update:",                   // 2
        "    who: created_by = me",    // 3
        "    stays:",                  // 4
        "      - draft",               // 5
        "      - sent",                // 6
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const wrong = errorsOf(diagnostics).find((d) => d.code === "wrong-type");
    expect(wrong, "wrong-type should fire").toBeDefined();
    expect(wrong!.message).toContain("string");
    expect(wrong!.pos.line).toBe(5);
  });

  it("flags a branch missing 'who'", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                   // 1
        "  update:",                   // 2
        "    while: status = 'draft'", // 3
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const missing = errorsOf(diagnostics).find((d) => d.code === "missing-who");
    expect(missing, "missing-who should fire").toBeDefined();
    expect(missing!.pos.line).toBe(3);
    expect(missing!.hint).toContain("who");
  });

  it("flags a relations file with missing 'where'", () => {
    write(
      "relations.yaml",
      [
        "member_of(org):",
        "  table: memberships",
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const missing = errorsOf(diagnostics).find(
      (d) => d.code === "missing-required"
    );
    expect(missing, "missing-required should fire").toBeDefined();
    expect(missing!.message).toContain("where");
  });

  it("flags unknown top-level keys in config", () => {
    write(
      "rls.config.yaml",
      [
        "identity: auth.uid()",
        "notakey: oops",
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const unknown = errorsOf(diagnostics).find((d) => d.code === "unknown-key");
    expect(unknown).toBeDefined();
    expect(unknown!.message).toContain("'notakey'");
    expect(unknown!.pos.line).toBe(2);
  });

  it("surfaces YAML parse errors", () => {
    write("a.rls.yaml", "invoices:\n  read: [unterminated\n");
    const { diagnostics } = loadRules(dir);
    const parseErr = errorsOf(diagnostics).find(
      (d) => d.code === "yaml-parse-error"
    );
    expect(parseErr).toBeDefined();
  });

  it("ignores files that are not config/relations/*.rls.yaml", () => {
    write("notes.yaml", "garbage: [\n");
    write("README.md", "hi");
    const { diagnostics, resources } = loadRules(dir);
    expect(diagnostics).toEqual([]);
    expect(resources).toEqual([]);
  });

  it("reports an error when the directory does not exist", () => {
    const { diagnostics } = loadRules(join(dir, "does-not-exist"));
    const err = errorsOf(diagnostics);
    expect(err).toHaveLength(1);
    expect(err[0]!.code).toBe("rls-dir-missing");
  });
});

describe("loader: conditions", () => {
  it("surfaces sql-level errors inside 'who' with the right position", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                   // 1
        "  read: created_by = null",   // 2
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "compare-null");
    expect(d).toBeDefined();
    expect(d!.pos.line).toBe(2);
  });

  it("flags a subquery inside 'while'", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                   // 1
        "  update:",                   // 2
        "    - who: created_by = me",  // 3
        "      while: exists(select 1 from memberships)", // 4
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "subquery-not-allowed");
    expect(d).toBeDefined();
    expect(d!.pos.line).toBe(4);
  });

  it("parses the 'where' clause of each relation", () => {
    write(
      "relations.yaml",
      [
        "member_of(org):",
        "  table: memberships",
        "  where: user_id = me and org_id = org",
        "",
      ].join("\n")
    );
    const { relations, diagnostics } = loadRules(dir);
    expect(diagnostics).toEqual([]);
    expect(relations[0]!.where.expr?.kind).toBe("and");
  });

  it("flags sql errors inside a relation where clause", () => {
    write(
      "relations.yaml",
      [
        "admin_of(org):",
        "  table: memberships",
        "  where: role = null",
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    expect(errorsOf(diagnostics).some((d) => d.code === "compare-null")).toBe(true);
  });

  it("flags duplicate relation names", () => {
    write(
      "relations.yaml",
      [
        "member_of(org):",       // 1
        "  table: memberships",
        "  where: user_id = me",
        "member_of(x):",         // 4
        "  table: memberships",
        "  where: user_id = me",
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const dup = errorsOf(diagnostics).find((d) => d.code === "duplicate-relation");
    expect(dup).toBeDefined();
    expect(dup!.pos.line).toBe(4);
    expect(dup!.hint).toContain("1:1");
  });

  it("flags a branch that has both 'who' and 'sql'", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                 // 1
        "  update:",                 // 2
        "    who: created_by = me",  // 3
        "    sql: 'true'",           // 4
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "who-and-sql");
    expect(d).toBeDefined();
    expect(d!.pos.line).toBe(4);
  });
});

describe("loader: position mapping through quoted and block scalars", () => {
  it("maps inside a single-quoted scalar past the opening quote", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",
        "  read: 'created_by = null'",
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "compare-null");
    expect(d).toBeDefined();
    // "created_by = null" opens at col 9 ('); value starts at col 10. 'null' is 13 chars in.
    expect(d!.pos).toMatchObject({ line: 2, column: 23 });
  });

  it("maps inside a double-quoted scalar past the opening quote", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",
        '  read: "created_by = null"',
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "compare-null");
    expect(d).toBeDefined();
    expect(d!.pos).toMatchObject({ line: 2, column: 23 });
  });

  it("maps inside a block literal scalar across lines", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",                    // 1
        "  update:",                    // 2
        "    - who: created_by = me",   // 3
        "      stays: |",               // 4
        "        other_col = 1",        // 5
        "        or x = null",          // 6
        "        or y = 2",             // 7
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "compare-null");
    expect(d).toBeDefined();
    expect(d!.pos.line).toBe(6);
    expect(d!.pos.column).toBe(16);
  });

  it("maps inside a plain multi-line scalar", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",            // 1
        "  read: created_by",   // 2
        "    = null",           // 3
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "compare-null");
    expect(d).toBeDefined();
    expect(d!.pos.line).toBe(3);
    expect(d!.pos.column).toBe(7);
  });
});

describe("loader: unterminated strings", () => {
  it("points at the opening quote in a plain scalar", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",            // 1
        "  read: status = 'draft", // 2
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find(
      (e) => e.code === "unterminated-string"
    );
    expect(d).toBeDefined();
    // `status = ` is 9 chars from col 9 of the value; opening quote lands
    // at col 18.
    expect(d!.pos).toMatchObject({ line: 2, column: 18 });
  });
});

describe("loader: trailing SQL in conditions", () => {
  it("flags a trailing SQL clause with the right column", () => {
    write(
      "a.rls.yaml",
      [
        "invoices:",
        '  read: "created_by = me where false"',
        "",
      ].join("\n")
    );
    const { diagnostics } = loadRules(dir);
    const d = errorsOf(diagnostics).find((e) => e.code === "sql-parse-error");
    expect(d).toBeDefined();
    // 'where' lands at column 26 inside the quoted value.
    expect(d!.pos).toMatchObject({ line: 2, column: 26 });
    expect(d!.message).toContain("where");
  });
});

describe("formatDiagnostic", () => {
  it("renders file:line:column: severity: code: message plus optional hint", () => {
    const d: Diagnostic = {
      severity: "error",
      code: "unknown-key",
      message: "unknown key 'wile'.",
      pos: { file: "x.yaml", line: 3, column: 5 },
      hint: "did you mean 'while'?",
    };
    expect(formatDiagnostic(d)).toBe(
      "x.yaml:3:5: error: unknown-key: unknown key 'wile'.\n  hint: did you mean 'while'?"
    );
  });

  it("omits the hint line when no hint", () => {
    const d: Diagnostic = {
      severity: "warning",
      code: "soft",
      message: "mind the gap.",
      pos: { file: "x.yaml", line: 1, column: 1 },
    };
    expect(formatDiagnostic(d)).toBe("x.yaml:1:1: warning: soft: mind the gap.");
  });
});

// Avoid one of the above tests picking up the stray codesAt helper.
void codesAt;
