# Rules format

The rules are plain YAML. Structure (which clause is which) comes from YAML keys. Each condition is a SQL boolean expression, parsed by an existing Postgres expression parser ([`pgsql-ast-parser`](https://github.com/oguimbal/pgsql-ast-parser)). rrls has no grammar of its own.

## Files

```
rls/
  rls.config.yaml      # identity, schema, database url, where migrations go
  relations.yaml       # named paths from a row to the current user
  invoices.rls.yaml    # one file per resource (a file may hold more than one table)
  expenses.rls.yaml
```

### rls.config.yaml

```yaml
identity: current_setting('app.user_id', true)::uuid   # on Supabase: auth.uid()
schema: public                                         # for unqualified table names
database_url: env:DATABASE_URL                         # env:NAME reads an environment variable
migrations: supabase/migrations
```

`identity` is required. It's the only line that differs between plain Postgres and Supabase. The type of `me` comes from a trailing `::type` cast, or is known for `auth.uid()` (uuid).

### relations.yaml

```yaml
member_of(org):
  table: memberships
  where: user_id = me and org_id = org

admin_of(org):
  table: memberships
  where: user_id = me and org_id = org and role = 'admin'

folder_member(f):                 # two hops: folder, then its org
  table: folders
  where: id = f and member_of(org_id)

shared_with_me:
  table: document_shares
  where: document_id = row.id and user_id = me
```

The key is the relation's name and its parameters. In `where`:

- A bare column belongs to the join table (`user_id`, `org_id`, `role`).
- A parameter name stands for the argument passed in (`org`).
- `row.<column>` is a column of the row being protected (`row.id`).
- `me` is the current user.
- A relation call is a hop. Its arguments are columns of this join table.

Relations may not call each other in a loop.

### Resource files

```yaml
invoices:
  read: member_of(org_id)

  create:
    who: member_of(org_id)
    set: { created_by: me }

  update:
    - who: created_by = me
      while: status = 'draft'
      stays: status in ('draft', 'sent')
    - who: admin_of(org_id)

  delete:
    who: admin_of(org_id)
    while: status = 'draft'
```

Top-level keys are table names (`billing.invoices` for another schema). Each maps actions to a rule. A missing action means denied. A table with no actions is fully locked.

An action's value can be:

- **a string**: one branch with only `who` (`read: member_of(org_id)`)
- **a map**: one branch with clauses
- **a list** of strings or maps: several branches, any one of which grants access

## Branch keys

| Key | Means | Allowed on |
|---|---|---|
| `who` | Who gets this branch, and on which rows. Required. | all actions |
| `while` | The row as it is now: for reads, deletes, and the row before an update | read, update, delete |
| `stays` | The row after an update | update |
| `set` | Values a new or changed row is forced to contain: `{ column: me or a literal }` | create, update |
| `sql` | Raw SQL passed through unchecked. Always flagged in review. | all actions, replaces `who` |

The JSON Schema in `schema/rules.schema.json` describes these keys, so editors autocomplete them and catch misplaced keys before rrls runs.

## Conditions

A condition is a SQL boolean expression, limited to an allowlist so every rule stays checkable and explainable:

| Allowed | Example |
|---|---|
| comparisons | `created_by = me`, `amount < 1000`, `status <> 'paid'` |
| `and`, `or`, `not`, parentheses | `owner_id = me or (shared and not archived)` |
| `in`, `not in` with literals | `status in ('draft', 'sent')` |
| `is null`, `is not null` | `org_id is not null` |
| literals | `'text'`, `42`, `true`, `null` |
| columns, `me`, `row.<column>` | |
| relation calls | `member_of(org_id)`, `shared_with_me()` |
| `signed_in()`, `anyone()` | any signed-in user; every request (warns on writes) |

Anything else (subqueries, casts, arbitrary function calls, `= null`) is rejected with a message that says what to write instead. That's what `sql:` is for, when it's truly needed.

## How it compiles

| Rules | Postgres |
|---|---|
| `read` | `FOR SELECT USING (who AND while)` |
| `create` + `set` | `FOR INSERT WITH CHECK (who AND col = value)` |
| `update` | `FOR UPDATE USING (who AND while) WITH CHECK (who AND stays AND set)` |
| `delete` | `FOR DELETE USING (who AND while)` |
| relation | `EXISTS (SELECT 1 FROM join_table WHERE ...)` |
| `me` | `(select <identity>)`, wrapped so it runs once per query, not per row |

Each branch becomes its own permissive policy, named `<table>_<action>_<n>`. Postgres ORs permissive policies, which matches a list of branches.

Always emitted with the policies: `ENABLE` and `FORCE ROW LEVEL SECURITY`, a `REVOKE` plus a `GRANT` per allowed action, a suggested index per relation path, and a drop-and-recreate migration for changed policies.

## What validate checks

- **Shape:** the JSON Schema (unknown keys, wrong types), then the allowlist walk over each condition.
- **Schema:** tables, columns, relation join tables, enum labels, literal types, `me` against the column type, arity of relation calls.
- **Relations:** loops, unused parameters, joins that no foreign key ties together (a warning).
- **Clauses:** `while` on create, `stays` outside update, `set` on read or delete, `anyone()` on writes, `sql`.
- **`open-update`:** an update branch with `while` and no `stays` that covers it. This is the self-approval bug: the row is checked before the edit and nothing limits what it becomes after.

Every message names the file, line and column. Positions come from the YAML parser for the key, plus the expression parser's offset inside the value.

## Examples of mistakes it catches

```yaml
expenses:
  update:
    who: submitted_by = me
    while: status = 'pending'        # open-update: can set status to 'approved'
invoices:
  read: member_of(org)               # unknown-column, did you mean 'org_id'?
  delete:
    who: admin_of(org_id)
    while: status = 'drafted'        # unknown-enum-label, did you mean 'draft'?
```
