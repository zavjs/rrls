# Roadmap

Each step is one branch and one PR. Each ends with something Henri can run and see. Do one step, show the result, stop.

Status: ☐ not started · ◐ in progress · ☑ done

## Milestone 1: read and validate the rules

- ☐ **0. Scaffold.** package.json, tsconfig (strict, ESM), vitest, tsx, `src/cli.ts` printing help, an empty `examples/basic/` with `schema.sql` (orgs, users, memberships, invoices, expenses, folders, documents, document_shares).
  *Done when:* `npm test` passes and `npx tsx src/cli.ts --help` prints usage.
- ☐ **1. Lexer.** Tokens for words, quoted strings with `''`, numbers and punctuation, each with file:line:col.
  *Done when:* tests cover every token kind and point at the right column.
- ☐ **2. Rule parser.** Branches, `while`, `stays`, `must set`, `and`/`or`/`not`, `in`, `is null`, bare relations. Plain-data AST.
  *Done when:* every rule in the spec parses, and the error tests in RULES-FORMAT give readable messages.
- ☐ **3. Relation parser.** Heads with parameters, bodies, hops.
  *Done when:* `folder_member(f): folders(id = f, member_of(org_id))` parses into a hop.
- ☐ **4. Loader.** Reads `rls/`, keeps source positions even when a rule wraps over lines, collects diagnostics instead of throwing.
  *Done when:* `rrls validate` with no database prints syntax errors with file:line:col and exits 1.
- ☐ **5. Schema snapshot.** `rrls schema` reads tables, columns, enums and foreign keys into JSON. `validate --schema-file` uses it offline.
  *Done when:* running it on the example database gives a JSON file that the tests use as a fixture.
- ☐ **6. Validator: names.** Tables, columns, relations, arity, loops, with "did you mean".
- ☐ **7. Validator: types.** Literal types, enum labels, `me` against the column, foreign-key warnings on joins.
- ☐ **8. Validator: shape.** `open-update`, `while` on create, `stays` outside update, `must set` on read or delete, `anyone` on writes, raw sql.
  *Done when:* the example passes with exactly one warning, the expense self-approval bug.

## Milestone 2: compile

- ☐ **9. One policy.** `read` for one table to `CREATE POLICY` SQL. Snapshot tests.
- ☐ **10. All actions.** create, update (USING + WITH CHECK), delete; `me` wrapped in `(select ...)`; ENABLE + FORCE; REVOKE + GRANT.
- ☐ **11. Relations.** `EXISTS` subqueries, hops, index hints. Deal with the recursion trap: a policy on invoices reads memberships, which has its own RLS. Agree on the fix (likely `SECURITY DEFINER` helper functions with a fixed `search_path`) before coding it.
- ☐ **12. Migration file.** Drop-and-recreate per resource, written to the configured folder with a timestamp. Byte-identical output for identical input.
  *Done when:* the migration applies cleanly to the example database, twice in a row.

## Milestone 3: check

- ☐ **13. Throwaway database.** Start Postgres in Docker (or use `DATABASE_URL`), apply schema and migration, tear down.
- ☐ **14. Rules evaluator.** Interprets the rules in TypeScript for a given user and row: the oracle. Not built from the SQL (see PHILOSOPHY 3).
- ☐ **15. Personas.** Built from the relations: someone on each side of each relation, plus signed in with no org, and anonymous.
- ☐ **16. Edge rows.** Seed rows in every state the rules name, plus null foreign keys.
- ☐ **17. The grid.** Every persona tries every action on every row, each in a savepoint that's rolled back. Updates also try changing the columns that `while`, `stays` and `must set` mention.
- ☐ **18. Report.** The grid with `ok`/`LEAK`/`BLOCK`, one WHO/DID/CHANGED/RULE/WHY/FIX block per mismatch, exit 1 on any mismatch, `--markdown` report.
  *Done when:* the example shows the expense LEAK exactly as in the spec, and adding `stays status = 'pending'` makes it pass.

## Milestone 4: explain and diff

- ☐ **19. explain.** The per-table table from the spec (ACTION, WHO, WHICH ROWS, ONLY WHILE, AFTER THE EDIT, FORCED ON NEW ROW), warnings, and the "in words" paragraph.
- ☐ **20. diff.** Rules diff against a git ref: what changed, who gains or loses access (grid cells), and what RLS can't promise.

## Milestone 5: demo

- ☐ **21. Demo repo.** The orgs, invoices, expenses and documents app with the deliberately broken AI-written expense rule, a README walkthrough, and a recording of `validate`, `check` and the fix.

## Later

`init` from existing policies (two-grid comparison), `rrls mcp` server, GitHub Action PR comment, single binary with `bun build --compile`, index proof with `EXPLAIN`.
