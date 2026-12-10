// Load an rls/ directory. Parse YAML with positions, validate shape against
// schema/rules.schema.json, normalise each action to a list of branches.
// Diagnostics are data: this file never throws on bad user input.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LineCounter,
  parseDocument,
  isMap,
  isScalar,
  isSeq,
  type Document,
  type Node,
  type Pair,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

import {
  ACTIONS,
  type Action,
  type Branch,
  type Condition,
  type Config,
  type Diagnostic,
  type LoadedRules,
  type Position,
  type Resource,
  type SetEntry,
  type Table,
} from "./types.js";
import { parseCondition } from "./conditions.js";
import { valueOffsetToSource } from "./yaml-pos.js";

const SCHEMA_PATH = fileURLToPath(
  new URL("../schema/rules.schema.json", import.meta.url)
);
const SCHEMA = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));

const ajv = new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true });
ajv.addSchema(SCHEMA, "rules");
const validateConfig = ajv.getSchema(
  "rules#/$defs/config"
) as ValidateFunction;
const validateRelations = ajv.getSchema(
  "rules#/$defs/relations"
) as ValidateFunction;
const validateResource = ajv.getSchema(
  "rules#/$defs/resource"
) as ValidateFunction;

const BRANCH_KEYS = ["who", "while", "stays", "set", "sql"] as const;

const RELATION_KEY_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(\s*([^)]*)\s*\))?\s*$/;

type FileKind = "config" | "relations" | "resource";

export function loadRules(dir: string, cwd: string = process.cwd()): LoadedRules {
  const out: LoadedRules = {
    config: null,
    relations: [],
    resources: [],
    diagnostics: [],
  };

  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (e) {
    out.diagnostics.push({
      severity: "error",
      code: "rls-dir-missing",
      message: `cannot read rules directory '${relative(cwd, dir) || dir}'.`,
      pos: { file: dir, line: 1, column: 1 },
    });
    return out;
  }

  const files = entries
    .map((name) => ({ name, path: join(dir, name), kind: classify(name) }))
    .filter((f) => f.kind !== null && statSync(f.path).isFile()) as {
      name: string;
      path: string;
      kind: FileKind;
    }[];

  for (const f of files) {
    const rel = relative(cwd, f.path) || f.name;
    const source = readFileSync(f.path, "utf8");
    const lc = new LineCounter();
    const doc = parseDocument(source, { lineCounter: lc, keepSourceTokens: true });

    for (const err of doc.errors) {
      out.diagnostics.push({
        severity: "error",
        code: "yaml-parse-error",
        message: err.message.replace(/\s+at line \d+, column \d+:[\s\S]*$/, "."),
        pos: offsetToPos(rel, lc, err.pos[0]),
      });
    }

    if (doc.contents === null) continue;

    switch (f.kind) {
      case "config":
        loadConfig(out, rel, lc, doc);
        break;
      case "relations":
        loadRelations(out, rel, source, lc, doc);
        break;
      case "resource":
        loadResource(out, rel, source, lc, doc);
        break;
    }
  }

  return out;
}

function classify(name: string): FileKind | null {
  if (name === "rls.config.yaml") return "config";
  if (name === "relations.yaml") return "relations";
  if (name.endsWith(".rls.yaml")) return "resource";
  return null;
}

// ---------- config ----------

function loadConfig(
  out: LoadedRules,
  file: string,
  lc: LineCounter,
  doc: Document
): void {
  const data = doc.toJS() as Record<string, unknown>;
  if (!validateConfig(data)) {
    appendAjvErrors(out, file, lc, doc, validateConfig.errors ?? []);
    return;
  }
  const root = doc.contents as Node;
  const cfg: Config = {
    identity: String(data["identity"]),
    pos: offsetToPos(file, lc, startOf(root)),
  };
  if (typeof data["schema"] === "string") cfg.schema = data["schema"];
  if (typeof data["database_url"] === "string") cfg.database_url = data["database_url"];
  if (typeof data["migrations"] === "string") cfg.migrations = data["migrations"];
  out.config = cfg;
}

// ---------- relations ----------

function loadRelations(
  out: LoadedRules,
  file: string,
  source: string,
  lc: LineCounter,
  doc: Document
): void {
  const data = doc.toJS();
  if (!validateRelations(data)) {
    appendAjvErrors(out, file, lc, doc, validateRelations.errors ?? []);
    return;
  }
  const root = doc.contents;
  if (!isMap(root)) return;

  const seen = new Map<string, Position>();
  for (const pair of root.items) {
    const keyNode = pair.key as Scalar;
    const valueNode = pair.value;
    const rawKey = String(keyNode.value ?? "");
    const match = RELATION_KEY_RE.exec(rawKey);
    const keyPos = offsetToPos(file, lc, startOf(keyNode));
    if (!match) {
      out.diagnostics.push({
        severity: "error",
        code: "bad-relation-key",
        message: `'${rawKey}' is not a valid relation name.`,
        pos: keyPos,
        hint: "write it as 'name' or 'name(arg1, arg2)'.",
      });
      continue;
    }
    const name = match[1]!;
    const parameters = (match[2] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const previous = seen.get(name);
    if (previous) {
      out.diagnostics.push({
        severity: "error",
        code: "duplicate-relation",
        message: `relation '${name}' is defined more than once.`,
        pos: keyPos,
        hint: `first defined at ${previous.file}:${previous.line}:${previous.column}.`,
      });
    } else {
      seen.set(name, keyPos);
    }

    if (!isMap(valueNode)) continue; // schema already errored
    const table = scalarValue(valueNode, "table");
    const wherePair = pairFor(valueNode, "where");
    if (!table || !wherePair || !isScalar(wherePair.value)) continue;

    const whereCondition = makeCondition(
      out,
      wherePair.value as Scalar,
      source,
      lc,
      file
    );
    out.relations.push({
      name,
      parameters,
      table,
      where: whereCondition,
      pos: keyPos,
    });
  }
}

function makeCondition(
  out: LoadedRules,
  node: Scalar,
  source: string,
  lc: LineCounter,
  file: string
): Condition {
  const text = String(node.value ?? "");
  const mapOffset = (vOff: number): Position => {
    const sOff = valueOffsetToSource(node, source, vOff);
    const lp = lc.linePos(sOff);
    return { file, line: lp.line, column: lp.col };
  };
  const pos = mapOffset(0);
  const { expr, diagnostics } = parseCondition(text, pos, mapOffset);
  for (const d of diagnostics) out.diagnostics.push(d);
  return { text, pos, expr };
}

// ---------- resource ----------

function loadResource(
  out: LoadedRules,
  file: string,
  source: string,
  lc: LineCounter,
  doc: Document
): void {
  const data = doc.toJS();
  if (!validateResource(data)) {
    appendAjvErrors(out, file, lc, doc, validateResource.errors ?? []);
    // Fall through and best-effort normalise what we can, so tests can
    // see positions on the surviving pieces.
  }
  const root = doc.contents;
  if (!isMap(root)) return;

  const resource: Resource = { file, tables: [] };
  for (const tablePair of root.items) {
    if (!isScalar(tablePair.key)) continue;
    const tableName = String(tablePair.key.value);
    const tableNode = tablePair.value;
    if (!isMap(tableNode)) continue;

    const table: Table = {
      name: tableName,
      pos: offsetToPos(file, lc, startOf(tablePair.key as Node)),
      actions: {},
    };

    for (const actionPair of tableNode.items) {
      if (!isScalar(actionPair.key)) continue;
      const actionName = String(actionPair.key.value);
      if (!isAction(actionName)) continue;
      const actionValueNode = actionPair.value as Node;
      const branches = normaliseAction(
        out,
        file,
        source,
        lc,
        actionName,
        actionValueNode
      );
      table.actions[actionName] = branches;
    }
    resource.tables.push(table);
  }
  out.resources.push(resource);
}

function isAction(s: string): s is Action {
  return (ACTIONS as readonly string[]).includes(s);
}

// ---------- action normalisation ----------

function normaliseAction(
  out: LoadedRules,
  file: string,
  source: string,
  lc: LineCounter,
  _action: Action,
  node: Node
): Branch[] {
  if (isScalar(node)) {
    const cond = makeCondition(out, node as Scalar, source, lc, file);
    return [{ pos: cond.pos, who: cond }];
  }
  if (isMap(node)) {
    const b = branchFromMap(out, file, source, lc, node);
    return b ? [b] : [];
  }
  if (isSeq(node)) {
    const branches: Branch[] = [];
    for (const item of node.items) {
      if (isScalar(item)) {
        const cond = makeCondition(out, item as Scalar, source, lc, file);
        branches.push({ pos: cond.pos, who: cond });
      } else if (isMap(item)) {
        const b = branchFromMap(out, file, source, lc, item);
        if (b) branches.push(b);
      }
    }
    return branches;
  }
  return [];
}

function branchFromMap(
  out: LoadedRules,
  file: string,
  source: string,
  lc: LineCounter,
  node: YAMLMap
): Branch | null {
  const branch: Branch = { pos: offsetToPos(file, lc, startOf(node)) };

  const who = scalarPair(node, "who");
  if (who) branch.who = makeCondition(out, who.node, source, lc, file);
  const whileP = scalarPair(node, "while");
  if (whileP) branch.while = makeCondition(out, whileP.node, source, lc, file);
  const stays = scalarPair(node, "stays");
  if (stays) branch.stays = makeCondition(out, stays.node, source, lc, file);
  const sql = scalarPair(node, "sql");
  if (sql)
    branch.sql = { text: sql.value, pos: offsetToPos(file, lc, startOf(sql.node)) };

  const setPair = pairFor(node, "set");
  if (setPair && isMap(setPair.value)) {
    const entries: SetEntry[] = [];
    const setMap = setPair.value;
    for (const p of setMap.items) {
      if (!isScalar(p.key)) continue;
      const column = String(p.key.value);
      const raw = isScalar(p.value) ? p.value.value : null;
      entries.push({
        column,
        value:
          raw === null || typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean"
            ? (raw as SetEntry["value"])
            : String(raw),
        pos: offsetToPos(file, lc, startOf(p.key as Node)),
      });
    }
    branch.set = {
      entries,
      pos: offsetToPos(file, lc, startOf(setPair.value as Node)),
    };
  }

  if (!branch.who && !branch.sql) {
    out.diagnostics.push({
      severity: "error",
      code: "missing-who",
      message: "branch needs a 'who' key (or 'sql' as an escape hatch).",
      pos: branch.pos,
      hint: "add 'who: <condition>' saying who this branch grants to.",
    });
  } else if (branch.who && branch.sql) {
    out.diagnostics.push({
      severity: "error",
      code: "who-and-sql",
      message: "a branch cannot have both 'who' and 'sql'; 'sql' replaces 'who'.",
      pos: branch.sql.pos,
      hint: "remove one of the two.",
    });
  }

  return branch;
}

// ---------- Ajv error mapping ----------

function appendAjvErrors(
  out: LoadedRules,
  file: string,
  lc: LineCounter,
  doc: Document,
  errors: ErrorObject[]
): void {
  for (const err of tidyAjvErrors(errors)) {
    const d = ajvErrorToDiagnostic(file, lc, doc, err);
    if (d) out.diagnostics.push(d);
  }
}

// Ajv emits a lot of errors when anyOf/oneOf schemas fail: one per branch
// of the union, at the parent path and at each child. Keep only the
// specific ones.
function tidyAjvErrors(errs: ErrorObject[]): ErrorObject[] {
  const paths = new Set(errs.map((e) => e.instancePath));
  const hasDeeperChild = (ip: string): boolean => {
    for (const p of paths) {
      if (p !== ip && p.startsWith(ip === "" ? "/" : ip + "/")) return true;
    }
    return false;
  };

  const kept: ErrorObject[] = [];
  const byPath = new Map<string, ErrorObject[]>();
  for (const e of errs) {
    if (e.keyword === "anyOf" || e.keyword === "oneOf") continue;
    // Drop type errors on a parent whose child already has specific errors.
    if (e.keyword === "type" && hasDeeperChild(e.instancePath)) continue;
    const list = byPath.get(e.instancePath) ?? [];
    list.push(e);
    byPath.set(e.instancePath, list);
  }
  for (const list of byPath.values()) {
    const hasStructural = list.some(
      (e) => e.keyword === "additionalProperties" || e.keyword === "required"
    );
    for (const e of list) {
      if (hasStructural && e.keyword === "type") continue;
      kept.push(e);
    }
  }
  return kept;
}

function ajvErrorToDiagnostic(
  file: string,
  lc: LineCounter,
  doc: Document,
  err: ErrorObject
): Diagnostic | null {
  // Skip anyOf/oneOf container errors; keep their leaf children, which
  // Ajv also emits when allErrors is on.
  if (err.keyword === "anyOf" || err.keyword === "oneOf") return null;

  const parentNode = nodeAtPath(doc, err.instancePath);

  if (err.keyword === "additionalProperties") {
    const badKey = (err.params as { additionalProperty: string }).additionalProperty;
    const keyNode = keyNodeInMap(parentNode, badKey);
    const pos = offsetToPos(file, lc, startOf(keyNode ?? parentNode));
    const hint = suggestFor(err.schemaPath);
    const d: Diagnostic = {
      severity: "error",
      code: "unknown-key",
      message: `unknown key '${badKey}'.`,
      pos,
    };
    if (hint) d.hint = hint;
    return d;
  }

  if (err.keyword === "required") {
    const missing = (err.params as { missingProperty: string }).missingProperty;
    const pos = offsetToPos(file, lc, startOf(parentNode));
    return {
      severity: "error",
      code: "missing-required",
      message: `missing required key '${missing}'.`,
      pos,
    };
  }

  if (err.keyword === "type") {
    const expected = (err.params as { type: string | string[] }).type;
    const pos = offsetToPos(file, lc, startOf(parentNode));
    const expStr = Array.isArray(expected) ? expected.join(" or ") : expected;
    return {
      severity: "error",
      code: "wrong-type",
      message: `expected ${expStr}.`,
      pos,
    };
  }

  // Catch-all (enum, pattern, etc.) — rare at this step.
  return {
    severity: "error",
    code: "bad-value",
    message: err.message ?? "invalid value.",
    pos: offsetToPos(file, lc, startOf(parentNode)),
  };
}

function suggestFor(schemaPath: string): string | undefined {
  // Suggest branch keys when inside a branch.
  if (schemaPath.includes("/branch/additionalProperties")) {
    return `allowed keys: ${BRANCH_KEYS.join(", ")}.`;
  }
  // Suggest actions when inside a resource table.
  if (schemaPath.includes("/resource/additionalProperties/additionalProperties")) {
    return `allowed keys: ${ACTIONS.join(", ")}.`;
  }
  return undefined;
}

// ---------- yaml AST helpers ----------

function offsetToPos(
  file: string,
  lc: LineCounter,
  offset: number | undefined
): Position {
  const safe = offset ?? 0;
  const lp = lc.linePos(safe);
  return { file, line: lp.line, column: lp.col };
}

function startOf(node: Node | null | undefined): number {
  if (!node) return 0;
  return node.range?.[0] ?? 0;
}

function nodeAtPath(doc: Document, instancePath: string): Node | null {
  if (!instancePath) return (doc.contents as Node) ?? null;
  const parts = instancePath
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node: Node | null = (doc.contents as Node) ?? null;
  for (const part of parts) {
    if (isMap(node)) {
      const pair: Pair | undefined = node.items.find(
        (p: Pair) => isScalar(p.key) && String((p.key as Scalar).value) === part
      );
      node = (pair?.value as Node) ?? null;
    } else if (isSeq(node)) {
      node = (node.items[Number(part)] as Node) ?? null;
    } else {
      return null;
    }
  }
  return node;
}

function keyNodeInMap(mapNode: Node | null, keyName: string): Node | null {
  if (!isMap(mapNode)) return null;
  for (const pair of mapNode.items) {
    if (isScalar(pair.key) && String(pair.key.value) === keyName) {
      return pair.key as Node;
    }
  }
  return null;
}

function pairFor(map: YAMLMap, key: string): Pair | null {
  for (const p of map.items) {
    if (isScalar(p.key) && String(p.key.value) === key) return p;
  }
  return null;
}

function scalarPair(map: YAMLMap, key: string): { value: string; node: Scalar } | null {
  const p = pairFor(map, key);
  if (!p || !isScalar(p.value)) return null;
  return { value: String(p.value.value), node: p.value };
}

function scalarValue(map: YAMLMap, key: string): string | undefined {
  const s = scalarPair(map, key);
  return s?.value;
}

// ---------- formatting ----------

export function formatDiagnostic(d: Diagnostic): string {
  const sev = d.severity === "warning" ? "warning" : "error";
  const head = `${d.pos.file}:${d.pos.line}:${d.pos.column}: ${sev}: ${d.code}: ${d.message}`;
  return d.hint ? `${head}\n  hint: ${d.hint}` : head;
}
