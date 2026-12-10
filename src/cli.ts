#!/usr/bin/env node
const USAGE = `rrls — Readable RLS for Postgres

Usage:
  rrls <command> [options]

Commands:
  validate   Parse rules and check them against the schema  (not yet)
  compile    Write policies and a migration                 (not yet)
  check      Run the grid against a throwaway database      (not yet)
  explain    Print the per-table access summary             (not yet)
  diff       Compare rules against a git ref                (not yet)
  schema     Snapshot the database schema to JSON           (not yet)

Options:
  -h, --help     Show this help
  -v, --version  Show version

See docs/ROADMAP.md for which commands are implemented.
`;

function main(argv: readonly string[]): number {
  const arg = argv[0];
  if (arg === undefined || arg === "--help" || arg === "-h" || arg === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (arg === "--version" || arg === "-v") {
    process.stdout.write("rrls 0.0.0\n");
    return 0;
  }
  process.stderr.write(`rrls: unknown command '${arg}'\n`);
  process.stderr.write("Run 'rrls --help' for usage.\n");
  return 1;
}

process.exit(main(process.argv.slice(2)));
