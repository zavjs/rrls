// Shared data types for rrls. All plain data, serialisable to JSON.

export type Position = {
  file: string;
  line: number;   // 1-based
  column: number; // 1-based
};

export type Severity = "error" | "warning";

export type Diagnostic = {
  severity: Severity;
  code: string;    // stable kebab-case (see docs/PHILOSOPHY.md and CLAUDE.md)
  message: string; // one plain sentence
  pos: Position;
  hint?: string;
};

export type Action = "read" | "create" | "update" | "delete";
export const ACTIONS: readonly Action[] = ["read", "create", "update", "delete"] as const;

// Parsed condition expression. The allowlist in docs/RULES-FORMAT.md
// decides which shapes appear here. Plain data so it can be snapshot-
// tested and serialised to JSON.
export type CompareOp = "=" | "!=" | "<" | "<=" | ">" | ">=";

export type Expr =
  | { kind: "bool";       value: boolean;           pos: Position }
  | { kind: "number";     value: number;            pos: Position }
  | { kind: "string";     value: string;            pos: Position }
  | { kind: "null";                                 pos: Position }
  | { kind: "column";     name: string;             pos: Position }
  | { kind: "me";                                   pos: Position }
  | { kind: "row-column"; name: string;             pos: Position }
  | { kind: "and";        parts: Expr[];            pos: Position }
  | { kind: "or";         parts: Expr[];            pos: Position }
  | { kind: "not";        operand: Expr;            pos: Position }
  | { kind: "compare";    op: CompareOp; left: Expr; right: Expr; pos: Position }
  | { kind: "in";         expr: Expr; values: Expr[]; negated: boolean; pos: Position }
  | { kind: "is-null";    expr: Expr; negated: boolean; pos: Position }
  | { kind: "call";       name: string; args: Expr[]; pos: Position };

export type Condition = {
  text: string;
  pos: Position;      // start of the condition text in the source file
  expr: Expr | null;  // null when parsing failed
};

export type Branch = {
  pos: Position;
  who?: Condition;
  while?: Condition;
  stays?: Condition;
  set?: { entries: SetEntry[]; pos: Position };
  sql?: { text: string; pos: Position };
};

export type SetEntry = {
  column: string;
  value: string | number | boolean | null;
  pos: Position;
};

export type Table = {
  name: string;
  pos: Position;
  actions: Partial<Record<Action, Branch[]>>;
};

export type Resource = {
  file: string;
  tables: Table[];
};

export type Relation = {
  name: string;
  parameters: string[];
  table: string;
  where: Condition;
  pos: Position;
};

export type Config = {
  identity: string;
  schema?: string;
  database_url?: string;
  migrations?: string;
  pos: Position;
};

export type LoadedRules = {
  config: Config | null;
  relations: Relation[];
  resources: Resource[];
  diagnostics: Diagnostic[];
};
