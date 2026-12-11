// Parse a rule condition with pgsql-ast-parser and walk the tree against
// the allowlist in docs/RULES-FORMAT.md. Produces a plain-data Expr tree
// and collects diagnostics; never throws on bad user input.
//
// Positions inside the condition text are mapped back to the source file
// with an optional callback (mapOffset). The loader builds that callback
// from the YAML scalar node so a quoted or block scalar reports correct
// file:line:col. When no callback is supplied (unit tests on raw
// strings), offsets are translated by walking the text itself.

import { parse } from "pgsql-ast-parser";
import type { Diagnostic, Expr, Position } from "./types.js";

type AnyNode = Record<string, unknown> & {
  type?: string;
  _location?: { start: number; end: number };
};

export type OffsetMapper = (offsetInText: number) => Position;

export function parseCondition(
  text: string,
  base: Position,
  mapOffset?: OffsetMapper
): { expr: Expr | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const map: OffsetMapper =
    mapOffset ?? ((o: number) => fallbackMap(text, base, o));

  let parsed: unknown;
  try {
    parsed = parse(text, { entry: "expr", locationTracking: true });
  } catch (e) {
    const err = e as {
      message?: string;
      offset?: number;
      token?: { offset?: number; text?: string; _location?: { start?: number } };
    };
    const message = err.message ?? "sql parse error.";
    let off = err.token?._location?.start ?? err.token?.offset;
    if (typeof off !== "number") {
      // Lexer errors (e.g. unterminated string) don't carry a token; the
      // only position signal is the "at line N col M" in the message.
      const m = message.match(/at line (\d+) col (\d+)/i);
      if (m) {
        off = textOffsetFromLineCol(text, Number(m[1]), Number(m[2]));
      }
    }
    if (typeof off !== "number") off = err.offset ?? 0;
    // If we're pointing at a bare quote and the string never closes, back
    // up to the opening quote and switch to a clearer message.
    const unterminated = isUnterminatedQuoteAt(text, off);
    diagnostics.push({
      severity: "error",
      code: unterminated ? "unterminated-string" : "sql-parse-error",
      message: unterminated
        ? "string is not closed before end of condition."
        : rewordParseError(message, err.token?.text),
      pos: map(Math.max(0, Math.min(off, text.length))),
      ...(unterminated
        ? { hint: "add a closing quote, or use '' inside a single-quoted string to mean a literal quote." }
        : {}),
    });
    return { expr: null, diagnostics };
  }

  const first = Array.isArray(parsed)
    ? ((parsed as AnyNode[])[0] as AnyNode | undefined)
    : (parsed as AnyNode | undefined);
  if (!first) {
    diagnostics.push({
      severity: "error",
      code: "sql-parse-error",
      message: "condition is empty.",
      pos: base,
    });
    return { expr: null, diagnostics };
  }

  const expr = walk(first, map, diagnostics);
  return { expr, diagnostics };
}

function rewordParseError(msg: string, tokenText?: string): string {
  // Find the first informative line: either the "Syntax error..." header
  // or an "Unexpected ..." line. Strip the "Instead, I was expecting..."
  // tail and the parser's token-class name prefix.
  const lines = msg.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const unexpected = lines.find((l) => /^Unexpected /i.test(l));
  if (unexpected) {
    // "Unexpected kw_where token: "where". Instead, I was expecting ..."
    const quoted = unexpected.match(/"([^"]+)"/);
    const word = quoted?.[1] ?? tokenText;
    if (word) return `unexpected '${word}' here.`;
    return "unexpected token here.";
  }
  const first = lines[0] ?? "";
  const stripped = first
    .replace(/^Syntax error at line \d+ col \d+:?\s*/i, "")
    .replace(/\.$/, "")
    .trim();
  return stripped ? stripped + "." : "sql parse error.";
}

function textOffsetFromLineCol(text: string, line: number, col: number): number {
  let si = 0;
  let curLine = 1;
  while (curLine < line && si < text.length) {
    if (text[si] === "\n") curLine++;
    si++;
  }
  return Math.min(si + Math.max(0, col - 1), text.length);
}

function isUnterminatedQuoteAt(text: string, offset: number): boolean {
  const ch = text[offset];
  if (ch !== "'" && ch !== '"') return false;
  // Scan forward from after this quote; if we reach end of text without
  // finding a matching closing quote (respecting '' doubling for single
  // quotes), it's unterminated.
  let i = offset + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === ch) {
      if (ch === "'" && text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return false;
    }
    if (ch === '"' && c === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    i++;
  }
  return true;
}

function fallbackMap(text: string, base: Position, offset: number): Position {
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

function posOf(node: AnyNode | undefined, map: OffsetMapper): Position {
  const start = node?._location?.start ?? 0;
  return map(start);
}

function walk(
  node: AnyNode,
  map: OffsetMapper,
  diagnostics: Diagnostic[]
): Expr | null {
  const pos = posOf(node, map);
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
      const operand = walk(node["operand"] as AnyNode, map, diagnostics);
      if (!operand) return null;
      if (op === "NOT") return { kind: "not", operand, pos };
      if (op === "IS NULL")
        return { kind: "is-null", expr: operand, negated: false, pos };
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

      if (op === "=" || op === "!=" || op === "<>") {
        const leftNull = left?.type === "null";
        const rightNull = right?.type === "null";
        if (leftNull || rightNull) {
          const nullNode = leftNull ? left : right;
          diagnostics.push({
            severity: "error",
            code: "compare-null",
            message: "cannot compare with null using '=' or '!='.",
            pos: posOf(nullNode, map),
            hint: op === "=" ? "use 'is null' instead." : "use 'is not null' instead.",
          });
          return null;
        }
      }

      if (op === "AND" || op === "OR") {
        const l = walk(left, map, diagnostics);
        const r = walk(right, map, diagnostics);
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
        const lhs = walk(left, map, diagnostics);
        if (!lhs) return null;
        if (right?.type !== "list") {
          diagnostics.push({
            severity: "error",
            code: "in-rhs-must-be-list",
            message: "'in' must be followed by '(literal, literal, ...)'.",
            pos: posOf(right, map),
          });
          return null;
        }
        const values: Expr[] = [];
        const exprs = (right as { expressions?: AnyNode[] }).expressions ?? [];
        let anyBad = false;
        for (const item of exprs) {
          const v = walk(item, map, diagnostics);
          if (!v) {
            anyBad = true;
            continue;
          }
          if (v.kind === "null") {
            diagnostics.push({
              severity: "error",
              code: "null-in-list",
              message: "'in' list cannot contain null; it would silently deny every row.",
              pos: v.pos,
              hint: "test for null separately with 'is null' or 'is not null'.",
            });
            anyBad = true;
            continue;
          }
          if (!isLiteral(v)) {
            diagnostics.push({
              severity: "error",
              code: "in-value-not-literal",
              message: "values in 'in (...)' must be literals (string, number, boolean).",
              pos: v.pos,
            });
            anyBad = true;
            continue;
          }
          values.push(v);
        }
        if (anyBad) return null;
        return { kind: "in", expr: lhs, values, negated: op === "NOT IN", pos };
      }

      if (
        op === "=" ||
        op === "!=" ||
        op === "<>" ||
        op === "<" ||
        op === "<=" ||
        op === ">" ||
        op === ">="
      ) {
        const l = walk(left, map, diagnostics);
        const r = walk(right, map, diagnostics);
        if (!l || !r) return null;
        const normOp = op === "<>" ? "!=" : op;
        return {
          kind: "compare",
          op: normOp as "=" | "!=" | "<" | "<=" | ">" | ">=",
          left: l,
          right: r,
          pos,
        };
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
      const funcSpec = node["function"] as
        | { name?: string; schema?: string }
        | undefined;
      if (funcSpec?.schema) {
        diagnostics.push({
          severity: "error",
          code: "qualified-call",
          message: `qualified function call '${funcSpec.schema}.${funcSpec.name}' is not allowed.`,
          pos,
          hint: "call the relation by its bare name.",
        });
        return null;
      }
      for (const arg of (node["args"] as AnyNode[] | undefined) ?? []) {
        if (arg?.type === "select" || arg?.type === "values") {
          diagnostics.push({
            severity: "error",
            code: "subquery-not-allowed",
            message: "subqueries are not allowed in a rule condition.",
            pos: posOf(arg, map),
            hint: "define a named relation in relations.yaml and call it by name.",
          });
          return null;
        }
      }
      const args: Expr[] = [];
      for (const arg of (node["args"] as AnyNode[] | undefined) ?? []) {
        const a = walk(arg, map, diagnostics);
        if (!a) return null;
        args.push(a);
      }
      return { kind: "call", name: String(funcSpec?.name ?? ""), args, pos };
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
  return (
    e.kind === "number" ||
    e.kind === "string" ||
    e.kind === "bool" ||
    e.kind === "null"
  );
}
