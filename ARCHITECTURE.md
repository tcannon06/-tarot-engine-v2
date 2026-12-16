# Architecture and cutover contract

Public repository is code only; all runtime data must live outside the checkout, in a private database and private backup store. No credentials, actual questions, readings, scores, or private source snapshots in public Git. No external dependencies for the core. Node.js 22 / SQLite is the production-facing runtime; Python 3.11+ is the draw runner, reference implementation and offline migration utility. Host compatibility must be verified before deploying. Do not expose the CLI as an unauthenticated web endpoint.

## Pipeline

Private versioned definition + contextual matrix -> config hash -> preflight -> immutable draw capture -> complete interpretation submission -> validation -> one SQLite transaction (archive + score projection + metrics) -> readback verification -> report. Retry same ID; never redraw on interpretation or completion failure. Only runtime captures have runtime-generated status; this is not independent verification. Existing historical, reported-protocol, trace-audited, mirror, hand, custom and testing records remain separate. Durable intents block redraw of interrupted captures; caught failures preserve partial output. Hard crashes may leave an intent with unknown output. The Node service supports explicit remaining-deck clarifiers; failed clarifier reconciliation and formal approval checks still require implementation before production.

Each primary batch gets a fresh SystemRandom deck per spread and independent orientation. No draws in CI; synthetic fixtures only. Standard 105 requires 11 spreads, 105 positions, first spread 13. Config hash pins exact questions and matrix. Full and adjusted scopes, position-weighted, equal-spread, theme-balanced, equal-session and equal-day are distinct. Raw normalized index has mathematical zero midpoint, NOT a claim that zero is the expected random baseline. Preserve historical expected/adjusted baseline definitions; do not activate a new baseline formula without parity and approval. Missing eligible scores are never substituted with zero. No model scoring. No comparison across incompatible configurations without explicit common-question coverage.

## Migration

1. Freeze and identify the legacy Git commit and private hosting export; do not delete or mutate either. Reconcile any later records absent from the Git checkpoint.
2. Run migrate without --apply on a local authenticated clone, pinned to an immutable commit. Verify base/segment/archives against manifest Git blob hashes. Compare counts and investigate duplicate identities. Do not treat ledger counts as unique readings or overwrite original records.
3. Apply into an empty private DB. Source files are retained byte-for-byte with Git blob and SHA256, and ordered legacy ledger projections are stored separately. This is preservation, NOT promotion to V2 tracking statistics.
4. Reconcile source inventories, corrections, excluded/invalidated attempts, uncertain timestamps, duplicate crosswalks, exact questions, score versions, archived narratives and trace eligibility. Import missing SiteGround-only data through a separately reviewed adapter. Verify historical reports against source checkpoints, including baseline, daily/theme waves, pre/post event splits and weighted indices.
5. Validate full 105 and mirrored definitions; paired reception/initiative, hand pulls and clarifier handling; test failure recovery and report parity. Test privacy, authenticated transport, backups/restore and concurrency on actual hosting. Only after all checks pass switch production. Retain prior private system read-only for rollback.

## Current scope

Node direct API, Python reference runtime, and initial Git legacy snapshot importer. No hosting/API deployment, no migration execution, no actual historical data in the public repo. No claim of complete standard workflow parity. Remaining gates: exact canonical scoring/baseline verification, original-source deduplication and corrections, hard-crash reconciliation, clarifier failure recovery, mirror and paired spread adapters, authenticated endpoint and durable remote receipts, historical report promotion and parity, backup restore test.
