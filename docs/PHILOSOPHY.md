# Philosophy

These are the rules every change has to respect. When a design choice is unclear, the answer usually comes from one of them.

## 1. The intent is the source of truth

The `rls/` folder is what people read, review and change. Policies and migrations are output, like compiled code. Nobody edits generated SQL by hand, and no feature should encourage it.

## 2. The tool has no AI in it

`validate`, `compile`, `check`, `explain` and `diff` are deterministic code. The thing that verifies AI-written access rules can't be another model's opinion. The same input always gives the same SQL and the same grid.

AI shows up only through the person's own agent: it writes the rules file, and later translates old policies in `init`. rrls never needs an API key and never sends the schema anywhere.

## 3. The check can't be circular

`check` compares what the database did with what the rules say. "What the rules say" comes from an evaluator that interprets the rules directly in TypeScript, separate from the SQL compiler. If both came from the same SQL, a compiler bug would agree with itself and never show up.

## 4. Refuse rather than pretend

If RLS can't enforce something, say so. Don't emit SQL that looks like it does. Examples:

- "accountants can only mark invoices paid" is a column rule. RLS can't do it, so rrls warns and suggests a function or a trigger.
- A relation that doesn't match the schema fails at validate time, not at runtime.
- `sql('...')` passes raw SQL through, and it's always flagged in review, because rrls can't check or explain it.

## 5. Readable beats short

A rule reads top to bottom as who, while, stays, set, and each condition is plain SQL that anyone who knows Postgres already reads. We don't invent syntax: YAML gives the structure, SQL gives the conditions. When a shorter form would be harder to read aloud, keep the longer one. Output follows the same rule: `explain` and `check` mirror the rules file column by column, so the reviewer compares like with like.

## 6. Errors teach

Every message names the file, line and column, says what's wrong in one plain sentence, and suggests the fix when there's an obvious one. "invoices has no column 'org'. Did you mean 'org_id'?" beats "column not found".

## 7. Safe by default

- A missing action means denied.
- Every table in a rules file gets `ENABLE` and `FORCE ROW LEVEL SECURITY`, so table owners don't bypass it.
- Grants follow the rules: revoke everything, then grant only the actions that have rules.
- An update re-checks who after the edit, so nobody can move a row out of their own reach (for example by changing `org_id`).

## 8. Fit into what people already use

Output is plain SQL migrations in the folder the project already uses (Supabase, Prisma, Flyway, plain `db/migrations`). Reports are text in the terminal and markdown for pull requests. No new runtime service and no lock-in: deleting rrls leaves working policies behind.

## 9. Small steps, visible progress

The project is built one roadmap step at a time, and each step ends with something Henri can run and see. A half-built feature behind a flag is worse than a small finished one.
