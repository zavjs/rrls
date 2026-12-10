# Roadmap

Each step is one branch and one PR. Each ends with something Henri can run and see. Do one step, show the result, stop.

Status: ☐ not started · ◐ in progress · ☑ done

## Milestone 1: read and validate the rules

- ☐ **0. Scaffold.** package.json, tsconfig (strict, ESM), vitest, tsx, `src/cli.ts` printing help, an empty `examples/basic/` with `schema.sql` (orgs, users, memberships, invoices, expenses, folders, documents, document_shares).
  *Done when:* `npm test` passes and `npx tsx src/cli.ts --help` prints usage.
- ☐ **1. Loader and rules shape.** Read `rls/` with the `yaml` package, keeping source positions. A JSON Schema (`schema/rules.schema.json`) for config, relations and resource files; validate each file against it. Normalise every action to a list of branches (`who`, `while`, `stays`, `set`, `sql`). Collect diagnostics instead of throwing.
  *Done when:* `rrls validate` with no database prints shape errors (unknown key, `stays` given as a list, missing `who`) with file:line:col and exits 1.
- ☐ **2. Conditions.** Parse each condition with `pgsql-ast-parser` (`entry: 'expr'`, location tracking on). Walk the tree against the allowlist in RULES-FORMAT and convert it to our plain-data AST. Map parser offsets to file positions and reword parser errors in plain language.
  *Done when:* every rule in the example parses, and a subquery, a cast, an unknown function and `= null` each give a clear message pointing at the right column.
- ☐ **3. Relations.** Parse relation keys (`member_of(org)`), resolve names in `where` (join column, parameter, `row.<col>`, `me`), and hops.
  *Done when:* `folder_member(f)` resolves into a hop through `member_of`.
- ☐ **4. Schema snapshot.** `rrls schema` reads tables, columns, enums and foreign keys into JSON. `validate --schema-file` uses it offline.
  *Done when:* running it on the example database gives a JSON file that the tests use as a fixture.
- ☐ **5. Validator: names.** Tables, columns, relations, arity, loops, with "did you mean".
- ☐ **6. Validator: types.** Literal types, enum labels, `me` against the column, foreign-key warnings on joins.
- ☐ **7. Validator: shape.** `open-update`, `while` on create, `stays` outside update, `set` on read or delete, `anyone()` on writes, `sql`.
  *Done when:* the example passes with exactly one warning, the expense self-approval bug.

## Milestone 2: compile

- ☐ **8. One policy.** `read` for one table to `CREATE POLICY` SQL. Snapshot tests.
- ☐ **9. All actions.** create, update (USING + WITH CHECK), delete; `me` wrapped in `(select ...)`; ENABLE + FORCE; REVOKE + GRANT.
- ☐ **10. Relations.** `EXISTS` subqueries, hops, index hints. Deal with the recursion trap: a policy on invoices reads memberships, which has its own RLS. Agree on the fix (likely `SECURITY DEFINER` helper functions with a fixed `search_path`) before coding it.
- ☐ **11. Migration file.** Drop-and-recreate per resource, written to the configured folder with a timestamp. Byte-identical output for identical input.
  *Done when:* the migration applies cleanly to the example database, twice in a row.

## Milestone 3: check

- ☐ **12. Throwaway database.** Start Postgres in Docker (or use `DATABASE_URL`), apply schema and migration, tear down.
- ☐ **13. Rules evaluator.** Interprets the rules in TypeScript for a given user and row: the oracle. Not built from the SQL (see PHILOSOPHY 3).
- ☐ **14. Personas.** Built from the relations: someone on each side of each relation, plus signed in with no org, and anonymous.
- ☐ **15. Edge rows.** Seed rows in every state the rules name, plus null foreign keys.
- ☐ **16. The grid.** Every persona tries every action on every row, each in a savepoint that's rolled back. Updates also try changing the columns that `while`, `stays` and `set` mention.
- ☐ **17. Report.** The grid with `ok`/`LEAK`/`BLOCK`, one WHO/DID/CHANGED/RULE/WHY/FIX block per mismatch, exit 1 on any mismatch, `--markdown` report.
  *Done when:* the example shows the expense LEAK exactly as in the spec, and adding `stays status = 'pending'` makes it pass.

## Milestone 4: explain and diff

- ☐ **18. explain.** The per-table table from the spec (ACTION, WHO, WHICH ROWS, ONLY WHILE, AFTER THE EDIT, FORCED ON NEW ROW), warnings, and the "in words" paragraph.
- ☐ **19. diff.** Rules diff against a git ref: what changed, who gains or loses access (grid cells), and what RLS can't promise.

## Milestone 5: demo

- ☐ **20. Demo repo.** The orgs, invoices, expenses and documents app with the deliberately broken AI-written expense rule, a README walkthrough, and a recording of `validate`, `check` and the fix.

## Later

`init` from existing policies (two-grid comparison), `rrls mcp` server, GitHub Action PR comment, single binary with `bun build --compile`, index proof with `EXPLAIN`.
