# Definition of Done

A change is not ready for pull request review until all of the following
conditions are satisfied:

* **New tests pass:** Every newly added or updated test that covers the change
  passes locally.
* **Regression tests pass:** All existing tests pass before the change is
  submitted, as a required regression check.
* **Database validation passes:** Run `node tests/db-check.mjs` after database
  migrations or database-related changes.
* **Full test suite passes:** Run the complete suite with
  `node --test tests/*.test.mjs`; do not submit a pull request with skipped or
  failing tests.
* **Style guide compliance:** All changed code follows the
  [backend style guide](backend-style-guide.md), including naming, formatting,
  strict TypeScript, SQL parameterization, authorization, validation, and error
  handling conventions.
* **Review readiness:** Documentation and API contracts are updated, and the
  pull request description identifies what changed and how it was verified.

No pull request may be created until the new-test check, regression test check,
and backend style guide review are complete. A pull request does not close the
work item until all required CI checks pass and the changes receive repository
approval.