#!/usr/bin/env node
import { resolve } from "node:path";
import { formatDiagnostic, loadRules } from "./loader.js";

const USAGE = `rrls — Readable RLS for Postgres

Usage:
  rrls <command> [options]

Commands:
  validate [dir]   Check the rules in <dir> (default: rls) and exit 1 on error
  compile          Write policies and a migration                 (not yet)
  check            Run the grid against a throwaway database      (not yet)
  explain          Print the per-table access summary             (not yet)
  diff             Compare rules against a git ref                (not yet)
  schema           Snapshot the database schema to JSON           (not yet)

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
  if (arg === "validate") {
    return runValidate(argv.slice(1));
  }
  process.stderr.write(`rrls: unknown command '${arg}'\n`);
  process.stderr.write("Run 'rrls --help' for usage.\n");
  return 1;
}

function runValidate(args: readonly string[]): number {
  const dir = resolve(args[0] ?? "rls");
  const { diagnostics } = loadRules(dir);
  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warning");

  for (const d of diagnostics) {
    const line = formatDiagnostic(d);
    (d.severity === "error" ? process.stderr : process.stdout).write(line + "\n");
  }

  if (errors.length === 0 && warnings.length === 0) {
    process.stdout.write("rules ok.\n");
    return 0;
  }
  const summary = `${errors.length} error${errors.length === 1 ? "" : "s"}, ${warnings.length} warning${
    warnings.length === 1 ? "" : "s"
  }.`;
  process.stderr.write(summary + "\n");
  return errors.length > 0 ? 1 : 0;
}

process.exit(main(process.argv.slice(2)));
