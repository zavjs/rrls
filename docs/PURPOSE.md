# Purpose

## The problem

Today most RLS policies are written by AI from a prompt like "members can see their org's invoices". The person then reviews 40 lines of SQL by eye, or tries a few queries by hand. That's where mistakes slip through:

- an `OR` that lets rows with a null `org_id` in
- an update check that blocks a legitimate edit
- an insert that lets you write rows under someone else's name
- an update that checks the row before the edit but not after, so a member approves their own expense

Policies also end up scattered across migration files, mixed in with everything else, so nobody can answer "who can read invoices?" without reading SQL.

## The pitch

Access rules live in a short, readable file per resource. rrls compiles them to RLS policies and a migration, tests them as real users against a throwaway database, and explains any mismatch in one sentence.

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

## Who it's for

- Teams on Postgres or Supabase who let a coding agent write their access rules and want proof that the rules do what they say.
- The reviewer of a pull request, who should read the intent diff first and the SQL second.
- The coding agent itself, which calls `rrls check` before it says the work is done.

## Where it sits

The intent is the source. One readable file produces the policies, the migration, the tests and a plain-language summary.

rrls feeds existing tools rather than replacing them: the output is plain SQL that Supabase, Atlas, Prisma or Flyway picks up.

## v1 scope

1. The rules format: `read`, `create`, `update`, `delete`, with `who`, `while`, `stays`, `set` and relations, including multi-hop paths.
2. `validate`, `compile` and `check` against plain Postgres and Supabase. The identity line is the only difference between them.
3. The LEAK/BLOCK grid and one-sentence explanations in the terminal, plus a markdown report.
4. `explain` and `diff` in the table formats from the spec.
5. A demo repo (orgs, invoices, expenses, documents) with one deliberately broken AI-written rule that rrls catches.

## Not in v1

- `init` (translating existing policies into rules), the MCP server, the GitHub Action, index proof with `EXPLAIN`.
- Column-level rules. RLS controls rows, not columns. rrls says so and points to column grants or a trigger.
- Any database other than Postgres.
