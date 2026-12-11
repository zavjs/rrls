import { describe, expect, it } from "vitest";
import { parseCondition } from "../src/conditions.js";
import type { Expr, Position } from "../src/types.js";

const base: Position = { file: "x.yaml", line: 1, column: 1 };

function parse(text: string, pos: Position = base) {
  return parseCondition(text, pos);
}

function unwrap(e: Expr | null): Expr {
  if (!e) throw new Error("expected an expression");
  return e;
}

describe("conditions: valid shapes", () => {
  it("parses a single comparison with 'me'", () => {
    const { expr, diagnostics } = parse("created_by = me");
    expect(diagnostics).toEqual([]);
    const e = unwrap(expr);
    expect(e.kind).toBe("compare");
    if (e.kind === "compare") {
      expect(e.op).toBe("=");
      expect(e.left).toMatchObject({ kind: "column", name: "created_by" });
      expect(e.right).toMatchObject({ kind: "me" });
    }
  });

  it("parses and/or with the right precedence into nested nodes", () => {
    const { expr, diagnostics } = parse(
      "created_by = me and (shared = true or admin = true)"
    );
    expect(diagnostics).toEqual([]);
    const e = unwrap(expr);
    expect(e.kind).toBe("and");
    if (e.kind === "and") {
      expect(e.parts).toHaveLength(2);
      expect(e.parts[1]!.kind).toBe("or");
    }
  });

  it("flattens chained ANDs into a single and node", () => {
    const { expr } = parse("a = 1 and b = 2 and c = 3");
    const e = unwrap(expr);
    expect(e.kind).toBe("and");
    if (e.kind === "and") {
      expect(e.parts).toHaveLength(3);
    }
  });

  it("parses 'in' with a list of string literals", () => {
    const { expr, diagnostics } = parse("status in ('draft', 'sent')");
    expect(diagnostics).toEqual([]);
    const e = unwrap(expr);
    expect(e.kind).toBe("in");
    if (e.kind === "in") {
      expect(e.values).toHaveLength(2);
      expect(e.negated).toBe(false);
      expect(e.values[0]).toMatchObject({ kind: "string", value: "draft" });
    }
  });

  it("parses 'is null' and 'is not null'", () => {
    const yes = unwrap(parse("org_id is null").expr);
    const no = unwrap(parse("org_id is not null").expr);
    expect(yes.kind).toBe("is-null");
    expect(no.kind).toBe("is-null");
    if (yes.kind === "is-null") expect(yes.negated).toBe(false);
    if (no.kind === "is-null") expect(no.negated).toBe(true);
  });

  it("parses row.<column> as a row-column", () => {
    const { expr } = parse("user_id = row.id");
    const e = unwrap(expr);
    if (e.kind !== "compare") throw new Error("expected compare");
    expect(e.right).toMatchObject({ kind: "row-column", name: "id" });
  });

  it("parses a relation call and nested args", () => {
    const { expr, diagnostics } = parse("member_of(org_id)");
    expect(diagnostics).toEqual([]);
    const e = unwrap(expr);
    expect(e.kind).toBe("call");
    if (e.kind === "call") {
      expect(e.name).toBe("member_of");
      expect(e.args).toHaveLength(1);
      expect(e.args[0]).toMatchObject({ kind: "column", name: "org_id" });
    }
  });

  it("parses signed_in() with no args", () => {
    const { expr } = parse("signed_in()");
    const e = unwrap(expr);
    expect(e.kind).toBe("call");
    if (e.kind === "call") expect(e.name).toBe("signed_in");
  });
});

describe("conditions: positions", () => {
  it("points column references at the right column in the file", () => {
    //         123456789012345
    const t = "created_by = me";
    const { expr } = parse(t, { file: "x.yaml", line: 3, column: 7 });
    const e = unwrap(expr);
    if (e.kind !== "compare") throw new Error("expected compare");
    expect(e.left.pos).toEqual({ file: "x.yaml", line: 3, column: 7 });
    expect(e.right.pos).toEqual({ file: "x.yaml", line: 3, column: 20 });
  });
});

describe("conditions: diagnostics", () => {
  it("flags = null and suggests 'is null'", () => {
    const { expr, diagnostics } = parse("created_by = null");
    expect(expr).toBeNull();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.code).toBe("compare-null");
    expect(diagnostics[0]!.hint).toContain("is null");
    expect(diagnostics[0]!.pos.column).toBe(14);
  });

  it("flags != null and suggests 'is not null'", () => {
    const { diagnostics } = parse("org_id != null");
    expect(diagnostics[0]!.code).toBe("compare-null");
    expect(diagnostics[0]!.hint).toContain("is not null");
  });

  it("flags a subquery used as a function argument", () => {
    const { expr, diagnostics } = parse("exists(select 1 from memberships)");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("subquery-not-allowed");
  });

  it("flags a cast with the '::' shorthand", () => {
    const { expr, diagnostics } = parse("id::uuid = me");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("cast-not-allowed");
  });

  it("flags CAST(x AS y)", () => {
    const { diagnostics } = parse("cast(id as uuid) = me");
    expect(diagnostics[0]!.code).toBe("cast-not-allowed");
  });

  it("flags 'in' with a non-literal value in the list", () => {
    const { diagnostics } = parse("status in ('draft', other_column)");
    expect(diagnostics[0]!.code).toBe("in-value-not-literal");
  });

  it("flags 'in' where the right side is a single bare column", () => {
    // pgsql-ast-parser parses `in (x)` as `in` against a bare ref.
    const { diagnostics } = parse("status in (other_column)");
    expect(diagnostics[0]!.code).toBe("in-rhs-must-be-list");
  });

  it("flags qualified columns other than row", () => {
    const { diagnostics } = parse("mt.org_id = me");
    expect(diagnostics[0]!.code).toBe("qualified-column");
    expect(diagnostics[0]!.message).toContain("mt.org_id");
  });

  it("surfaces an sql parse error with a reworded message", () => {
    const { expr, diagnostics } = parse("foo bar baz");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("sql-parse-error");
    expect(diagnostics[0]!.message).not.toMatch(/^syntax error/i);
  });

  it("rejects trailing SQL after a valid expression (where-tail)", () => {
    const { expr, diagnostics } = parse("created_by = me where false");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("sql-parse-error");
    expect(diagnostics[0]!.message).toContain("where");
    expect(diagnostics[0]!.pos.column).toBe(17);
  });

  it("rejects trailing SQL after a valid expression (comma)", () => {
    const { expr, diagnostics } = parse("a = 1, b = 2");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("sql-parse-error");
  });

  it("rejects trailing SQL after a valid expression (semicolon)", () => {
    const { expr, diagnostics } = parse("status = 'draft'; drop table x");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("sql-parse-error");
  });

  it("rejects trailing SQL (order by)", () => {
    const { expr, diagnostics } = parse("x = 1 order by y");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("sql-parse-error");
  });

  it("flags null on the left of =", () => {
    const { expr, diagnostics } = parse("null = org_id");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("compare-null");
  });

  it("flags null inside 'in' list", () => {
    const { expr, diagnostics } = parse("status not in ('draft', null)");
    expect(expr).toBeNull();
    const d = diagnostics.find((x) => x.code === "null-in-list");
    expect(d).toBeDefined();
    expect(d!.hint).toContain("is null");
  });

  it("flags an unterminated string at the opening quote", () => {
    const { expr, diagnostics } = parse("status = 'draft");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("unterminated-string");
    expect(diagnostics[0]!.pos.column).toBe(10);
    expect(diagnostics[0]!.hint).toContain("closing quote");
  });

  it("flags an unterminated string on a later line of the condition", () => {
    const { expr, diagnostics } = parse("a = 1\nor b = 'oops");
    expect(expr).toBeNull();
    expect(diagnostics[0]!.code).toBe("unterminated-string");
    expect(diagnostics[0]!.pos.line).toBe(2);
    expect(diagnostics[0]!.pos.column).toBe(8);
  });

  it("flags a schema-qualified function call", () => {
    const { expr, diagnostics } = parse("pg_catalog.member_of(org_id)");
    expect(expr).toBeNull();
    const d = diagnostics.find((x) => x.code === "qualified-call");
    expect(d).toBeDefined();
    expect(d!.message).toContain("pg_catalog.member_of");
  });
});
