# Historical Migrations Archive

This directory contains historical database migration artifacts that have been preserved for provenance, auditability, and historical reference outside the active Prisma migration chain (`prisma/migrations/`).

## Preserved Artifacts

* `0_init/migration.sql`:
  * **Original Role:** Early cumulative squash / baseline migration file.
  * **Content Comparison:** Identical concatenation of the canonical sequential migrations (`20261012000000_init/migration.sql` + `20261013000000_audit_hardening_and_triggers/migration.sql`).
  * **Preservation Rationale:** Retained as a historical reference artifact. Placing `0_init` within the active `prisma/migrations/` directory causes lexical ordering conflicts (`42P07: relation "User" already exists`) on clean database replays. The canonical, reproducible chain is executed via `prisma/migrations/20261012000000_init` and `prisma/migrations/20261013000000_audit_hardening_and_triggers`.
