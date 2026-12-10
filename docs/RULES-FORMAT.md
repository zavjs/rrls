# Rules format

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

`identity` is required. It's the only line that differs between plain Postgres and Supabase. The type of `me` comes from a trailing `::type` cast, or is known for `auth.uid()` (uuid). Without a type, comparisons with `me` aren't type-checked, and validate warns.

### relations.yaml

```yaml
member_of(org):     memberships(user_id = me, org_id = org)
admin_of(org):      memberships(user_id = me, org_id = org, role = 'admin')
folder_member(f):   folders(id = f, member_of(org_id))           # two hops
shared_with_me:     document_shares(document_id = id, user_id = me)
```

The key is the name and its parameters. The body is the join table with conditions on it, comma meaning `and`. A top-level `relations:` key is optional.

Inside a body:

- **Left of a comparison:** a column of the join table.
- **Right of a comparison:** a parameter, `me`, a literal, or a column of the row being protected (`id` in `shared_with_me`).
- **A relation call inside a body is a hop:** its arguments are columns of this join table. `folder_member(f)` finds the folder, then checks `member_of` on the folder's `org_id`.
- Relations may not call each other in a loop.

### Resource files

```yaml
invoices:
  read:   member_of(org_id)
  create: member_of(org_id), must set created_by = me
  update: created_by = me while status = 'draft' stays status in ('draft', 'sent')
          or admin_of(org_id)
  delete: admin_of(org_id) while status = 'draft'
```

Top-level keys are table names (`billing.invoices` for another schema). Each maps the four actions to a rule. A missing action means denied. A table with no actions at all is fully locked.

An action may also be a YAML list, one branch per item.

## Grammar

```
rule     := branch ('or' branch)*
branch   := who ['while' cond] ['stays' cond] (','? 'must set' column '=' value)*

cond     := term ('and' term)*
term     := 'not' term | atom
atom     := '(' cond ('or' cond)* ')'
          | relation '(' args ')' | relation          -- bare word = relation without parameters
          | operand op operand                        -- op: = != <> < <= > >=
          | operand ['not'] 'in' '(' literal, ... ')'
          | operand 'is' ['not'] 'null'
          | 'signed_in' | 'anyone'
          | 'sql' '(' 'raw SQL' ')'
operand  := column | me | 'string' | number | true | false
value    := me | literal                              -- must set takes no columns
```

**A bare `or` always starts a new branch.** Each branch keeps its own `while`, `stays` and `must set`. To use `or` inside one clause, wrap it in parentheses: `while (status = 'draft' or status = 'sent')`, or use `in`.

Strings use single quotes; `''` escapes a quote. Comparing with `null` is an error: use `is null`.

## What each clause means

| Clause | Means | Allowed on |
|---|---|---|
| who | Who gets this branch, and on which rows | all actions |
| `while` | The row as it is now: for reads, deletes, and the row before an update | read, update, delete |
| `stays` | The row after an update | update |
| `must set col = value` | A new or changed row is forced to contain this | create, update |
| `signed_in` | Any request with an identity | anywhere |
| `anyone` | Every request, signed in or not. Warns on writes. | anywhere |

## How it compiles

| Rules | Postgres |
|---|---|
| `read` | `FOR SELECT USING (who AND while)` |
| `create` + `must set` | `FOR INSERT WITH CHECK (who AND col = value)` |
| `update` | `FOR UPDATE USING (who AND while) WITH CHECK (who AND stays AND must set)` |
| `delete` | `FOR DELETE USING (who AND while)` |
| relation | `EXISTS (SELECT 1 FROM join_table WHERE ...)` |
| `me` | `(select <identity>)`, wrapped so it runs once per query, not per row |

Each branch becomes its own permissive policy, named `<table>_<action>_<n>`. Postgres ORs permissive policies, which matches `or` between branches.

Always emitted with the policies: `ENABLE` and `FORCE ROW LEVEL SECURITY`, a `REVOKE` plus a `GRANT` per allowed action, a suggested index per relation path, and a drop-and-recreate migration for changed policies.

## What validate checks

- **Schema:** tables, columns, relation join tables, enum labels, literal types, `me` against the column type, arity of relation calls.
- **Relations:** loops, unused parameters, joins that no foreign key ties together (a warning).
- **Shape:** `while` on create, `stays` outside update, `must set` on read or delete, `anyone` on writes, raw `sql()`.
- **`open-update`:** an update branch with `while` and no `stays` that covers it. This is the self-approval bug: the row is checked before the edit and nothing limits what it becomes after.

## Examples of mistakes it catches

```yaml
expenses:
  update: submitted_by = me while status = 'pending'          # open-update: can set status to 'approved'
invoices:
  read: member_of(org)                                        # unknown-column, did you mean 'org_id'?
  delete: admin_of(org_id) while status = 'drafted'           # unknown-enum-label, did you mean 'draft'?
```
