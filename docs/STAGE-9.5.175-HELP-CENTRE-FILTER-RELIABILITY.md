# Stage 9.5.175 — Help Centre Filter Reliability

## Completed
- Corrected a browser JavaScript name collision between the FAQ content collection and the topic-filter element.
- Search now filters the FAQ collection, while topic selection and active-state rendering operate on the filter controls.
- Added a regression test to prevent the duplicate binding from returning.

## Customer experience
The Help Centre's topic filters and search can operate together without a script parse failure.

## Scope
- No database migration.
- No provider configuration or activation.
- No production deployment.
