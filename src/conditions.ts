// Parse a rule condition with pgsql-ast-parser and walk the tree against
// the allowlist in docs/RULES-FORMAT.md. The output is a plain-data Expr
// tree. Diagnostics are returned alongside, never thrown.

import { parse } from "pgsql-ast-parser";
import type { Diagnostic, Expr, Position } from "./types.js";

const SELECT_PREFIX = "SELECT ";

type AnyNode = Record<string, unknown> & { type?: string; _location?: { start: number; end: number } };

export function parseCondition(
  text: string,
  base: Position
): { expr: Expr | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const wrapped = SELECT_PREFIX + text;
  let stmts: unknown;
  try {
    stmts = parse(wrapped, { locationTracking: true });
  } catch (e) {
    const err = e as { message?: string; offset?: number; token?: unknown };
    const parserOffset =
      typeof err.offset === "number" ? err.offset : SELECT_PREFIX.length;
    const inText = Math.max(0, parserOffset - SELECT_PREFIX.length);
    diagnostics.push({
      severity: "error",
      code: "sql-parse-error",
      message: rewordParseError(err.message ?? "sql parse error."),
      pos: offsetInText(text, base, inText),
    });
    return { expr: null, diagnostics };
  }
  const expr = (stmts as Array<{ columns?: Array<{ expr?: AnyNode }> }> | undefined)
    ?.[0]?.columns?.[0]?.expr;
  if (!expr) {
    diagnostics.push({
      severity: "error",
      code: "sql-parse-error",
      message: "condition is empty.",
      pos: base,
    });
    return { expr: null, diagnostics };
  }
  const result = walk(expr, text, base, diagnostics);
  return { expr: result, diagnostics };
}

function rewordParseError(msg: string): string {
  const firstLine = msg.split(/\r?\n/)[0]?.trim() ?? msg;
  const trimmed = firstLine
    .replace(/^Syntax error at line \d+ col \d+:?\s*/i, "")
    .replace(/\.$/, "");
  return trimmed ? trimmed + "." : "sql parse error.";
}

function offsetInText(text: string, base: Position, offset: number): Position {
  let line = base.line;
  let col = base.column;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i++) {
    if (text[i] === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { file: base.file, line, column: col };
}

function posOf(node: AnyNode | undefined, text: string, base: Position): Position {
  const start = node?._location?.start ?? SELECT_PREFIX.length;
  return offsetInText(text, base, Math.max(0, start - SELECT_PREFIX.length));
}

function walk(
  node: AnyNode,
  text: string,
  base: Position,
  diagnostics: Diagnostic[]
): Expr | null {
  const pos = posOf(node, text, base);
  switch (node.type) {
    case "integer":
    case "numeric":
      return { kind: "number", value: Number(node["value"]), pos };
    case "string":
      return { kind: "string", value: String(node["value"] ?? ""), pos };
    case "boolean":
      return { kind: "bool", value: Boolean(node["value"]), pos };
    case "null":
      return { kind: "null", pos };

    case "ref": {
      const name = String(node["name"] ?? "");
      const table = (node["table"] as { name?: string } | undefined)?.name;
      if (table) {
        if (table === "row") return { kind: "row-column", name, pos };
        diagnostics.push({
          severity: "error",
          code: "qualified-column",
          message: `qualified column '${table}.${name}' is not allowed.`,
          pos,
          hint: "use a bare column, or 'row.<column>' to mean the row being protected.",
        });
        return null;
      }
      if (name === "me") return { kind: "me", pos };
      return { kind: "column", name, pos };
    }

    case "unary": {
      const op = String(node["op"] ?? "").toUpperCase();
      const operand = walk(node["operand"] as AnyNode, text, base, diagnostics);
      if (!operand) return null;
      if (op === "NOT") return { kind: "not", operand, pos };
      if (op === "IS NULL") return { kind: "is-null", expr: operand, negated: false, pos };
      if (op === "IS NOT NULL")
        return { kind: "is-null", expr: operand, negated: true, pos };
      diagnostics.push({
        severity: "error",
        code: "operator-not-allowed",
        message: `operator '${op.toLowerCase()}' is not allowed in a rule condition.`,
        pos,
      });
      return null;
    }

    case "binary": {
      const op = String(node["op"] ?? "").toUpperCase();
      const right = node["right"] as AnyNode;
      const left = node["left"] as AnyNode;

      if ((op === "=" || op === "!=" || op === "<>") && right?.type === "null") {
        diagnostics.push({
          severity: "error",
          code: "compare-null",
          message: "cannot compare with null using '=' or '!='.",
          pos: posOf(right, text, base),
          hint: op === "=" ? "use 'is null' instead." : "use 'is not null' instead.",
        });
        return null;
      }

      if (op === "AND" || op === "OR") {
        const l = walk(left, text, base, diagnostics);
        const r = walk(right, text, base, diagnostics);
        if (!l || !r) return null;
        const kind = op === "AND" ? "and" : "or";
        const parts: Expr[] = [];
        for (const child of [l, r]) {
          if (child.kind === kind) parts.push(...child.parts);
          else parts.push(child);
        }
        return { kind, parts, pos };
      }

      if (op === "IN" || op === "NOT IN") {
        const lhs = walk(left, text, base, diagnostics);
        if (!lhs) return null;
        if (right?.type !== "list") {
          diagnostics.push({
            severity: "error",
            code: "in-rhs-must-be-list",
            message: "'in' must be followed by '(literal, literal, ...)'.",
            pos: posOf(right, text, base),
          });
          return null;
        }
        const values: Expr[] = [];
        const exprs = (right as { expressions?: AnyNode[] }).expressions ?? [];
        for (const item of exprs) {
          const v = walk(item, text, base, diagnostics);
          if (!v) return null;
          if (!isLiteral(v)) {
            diagnostics.push({
              severity: "error",
              code: "in-value-not-literal",
              message: "values in 'in (...)' must be literals (string, number, boolean, null).",
              pos: v.pos,
            });
            return null;
          }
          values.push(v);
        }
        return { kind: "in", expr: lhs, values, negated: op === "NOT IN", pos };
      }

      if (op === "=" || op === "!=" || op === "<>" || op === "<" || op === "<=" || op === ">" || op === ">=") {
        const l = walk(left, text, base, diagnostics);
        const r = walk(right, text, base, diagnostics);
        if (!l || !r) return null;
        const normOp = op === "<>" ? "!=" : op;
        return { kind: "compare", op: normOp as "=" | "!=" | "<" | "<=" | ">" | ">=", left: l, right: r, pos };
      }

      diagnostics.push({
        severity: "error",
        code: "operator-not-allowed",
        message: `operator '${op.toLowerCase()}' is not allowed in a rule condition.`,
        pos,
      });
      return null;
    }

    case "cast": {
      diagnostics.push({
        severity: "error",
        code: "cast-not-allowed",
        message: "casts are not allowed in a rule condition.",
        pos,
        hint: "put any cast in 'identity' in rls.config.yaml, or rewrite the condition without it.",
      });
      return null;
    }

    case "call": {
      const funcName = String(
        (node["function"] as { name?: string } | undefined)?.name ?? ""
      );
      for (const arg of (node["args"] as AnyNode[] | undefined) ?? []) {
        if (arg?.type === "select" || arg?.type === "values") {
          diagnostics.push({
            severity: "error",
            code: "subquery-not-allowed",
            message: "subqueries are not allowed in a rule condition.",
            pos: posOf(arg, text, base),
            hint: "define a named relation in relations.yaml and call it by name.",
          });
          return null;
        }
      }
      const args: Expr[] = [];
      for (const arg of (node["args"] as AnyNode[] | undefined) ?? []) {
        const a = walk(arg, text, base, diagnostics);
        if (!a) return null;
        args.push(a);
      }
      return { kind: "call", name: funcName, args, pos };
    }

    case "select":
    case "values": {
      diagnostics.push({
        severity: "error",
        code: "subquery-not-allowed",
        message: "subqueries are not allowed in a rule condition.",
        pos,
      });
      return null;
    }

    default: {
      diagnostics.push({
        severity: "error",
        code: "not-allowed",
        message: `'${String(node.type)}' is not allowed in a rule condition.`,
        pos,
      });
      return null;
    }
  }
}

function isLiteral(e: Expr): boolean {
  return e.kind === "number" || e.kind === "string" || e.kind === "bool" || e.kind === "null";
}
