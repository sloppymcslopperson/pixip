Replace the prototype incrementally with a fresh, plugin-based codebase built core-out as a walking skeleton plus vertical slices, with the UI kept as a replaceable client and the old app runnable as the dogfood tool until cutover. The living plan is `docs/rewrite-plan.md`; the feature inventory (`docs/feature-inventory/`) is a menu, not scope, and this ticket is the program umbrella rather than an implementation unit.

### Rules

- Port observable functionality from the old app, not its module boundaries, wire frame names or client code patterns.
- Each slice is a normal FIT ticket that goes end to end and leaves the app demoable; order in the plan is a default the owner may reorder.
- The backend stays independent of the UI shell; UI-facing protocol/contributions are documented so the new shell can replace the reference client without backend changes.
- Decisions happen at the last responsible moment; write short notes or an ADR only when a choice is hard to reverse.
- Existing backlog tickets are re-triaged into slices or closed as superseded; they are not migrated wholesale.

### Verification

A slice is done when it is demoable against a real harness, its protocol contract and tests are updated, and earlier slices still work; cutover is when the new app is the preferred daily driver and the old board is archived.
