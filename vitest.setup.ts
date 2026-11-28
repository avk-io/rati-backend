/**
 * vitest.setup.ts — Enforces DATABASE_URL ends in _test for test suites.
 *
 * This file runs before every vitest test run (both unit and e2e). If the
 * database name does not end in _test the process aborts so that tests never
 * run against a production or local database by accident.
 */

const url = String(process.env.DATABASE_URL ?? "");
// Strip query string, then extract the database name after the last '/'.
const pathPart = url.split("?")[0];
const dbNameMatch = pathPart.match(/\/([^/]+)$/);
const dbName = dbNameMatch ? dbNameMatch[1] : "";

if (!dbName.endsWith("_test")) {
  console.error(
    `❌ DATABASE_URL "${url}" does not end in "_test". ` +
      "Tests aborted to prevent running against the wrong database.",
  );
  process.exit(1);
}