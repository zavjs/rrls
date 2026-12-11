// Map an offset inside a YAML scalar's parsed value back to an offset in
// the source file. Needed because the parsed value strips quotes, folds
// lines in plain and folded scalars, and drops the block-scalar header.
// Without this mapping, error positions drift for anything except a
// single-line plain scalar.

import type { Scalar } from "yaml";

export type ScalarKind =
  | "PLAIN"
  | "QUOTE_SINGLE"
  | "QUOTE_DOUBLE"
  | "BLOCK_LITERAL"
  | "BLOCK_FOLDED";

export function valueOffsetToSource(
  node: Scalar,
  source: string,
  valueOffset: number
): number {
  const range = node.range;
  if (!range) return 0;
  const [start, valueEnd] = range;
  const raw = source.slice(start, valueEnd);
  const kind = (node.type ?? "PLAIN") as ScalarKind;

  switch (kind) {
    case "QUOTE_SINGLE":
      return start + mapSingleQuoted(raw, valueOffset);
    case "QUOTE_DOUBLE":
      return start + mapDoubleQuoted(raw, valueOffset);
    case "BLOCK_LITERAL":
    case "BLOCK_FOLDED":
      return start + mapBlock(raw, valueOffset);
    case "PLAIN":
    default:
      return start + mapPlain(raw, valueOffset);
  }
}

function mapPlain(raw: string, vOff: number): number {
  let si = 0;
  let vi = 0;
  while (vi < vOff && si < raw.length) {
    if (raw[si] === "\n") {
      si++;
      while (si < raw.length && (raw[si] === " " || raw[si] === "\t")) si++;
      vi++; // folded newline becomes one space in value
      continue;
    }
    si++;
    vi++;
  }
  return si;
}

function mapSingleQuoted(raw: string, vOff: number): number {
  if (raw[0] !== "'") return 0;
  let si = 1;
  let vi = 0;
  while (vi < vOff && si < raw.length - 1) {
    const c = raw[si]!;
    if (c === "'" && raw[si + 1] === "'") {
      si += 2;
      vi++;
      continue;
    }
    if (c === "\n") {
      si++;
      while (si < raw.length && (raw[si] === " " || raw[si] === "\t")) si++;
      vi++;
      continue;
    }
    si++;
    vi++;
  }
  return si;
}

function mapDoubleQuoted(raw: string, vOff: number): number {
  if (raw[0] !== '"') return 0;
  let si = 1;
  let vi = 0;
  while (vi < vOff && si < raw.length - 1) {
    const c = raw[si]!;
    if (c === "\\" && si + 1 < raw.length - 1) {
      si += 2;
      vi++;
      continue;
    }
    if (c === "\n") {
      si++;
      while (si < raw.length && (raw[si] === " " || raw[si] === "\t")) si++;
      vi++;
      continue;
    }
    si++;
    vi++;
  }
  return si;
}

function mapBlock(raw: string, vOff: number): number {
  // Skip the header line (the | or > plus any chomping indicator).
  let si = raw.indexOf("\n");
  if (si < 0) return raw.length;
  si++;
  // Determine the block indent from the first content line.
  let indent = 0;
  while (si + indent < raw.length && raw[si + indent] === " ") indent++;
  // Jump past the leading indent on the first line.
  si += indent;
  let vi = 0;
  while (vi < vOff && si < raw.length) {
    const c = raw[si]!;
    if (c === "\n") {
      si++;
      vi++;
      // Strip the block indent on the next content line, as long as it
      // is there.
      let skipped = 0;
      while (skipped < indent && si < raw.length && raw[si] === " ") {
        si++;
        skipped++;
      }
      continue;
    }
    si++;
    vi++;
  }
  return si;
}
