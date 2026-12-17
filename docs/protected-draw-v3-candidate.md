# Protected execution separation — inactive review candidate

## Objective
Keep the existing external Python RNG, exact deck, orientation and encrypted capture intact. Move public request/reservation/capture files off the executable default branch so that its workflow can be protected independently. No score, definition, historical ledger, report, or private credential is modified by this candidate.

## Proposed transport
- The caller registers an explicit request and its exact definition/matrix privately, with an expected-head lease, and secures the recovery certificate/key as in V2. It creates one public owner-authored issue containing ONLY the same opaque request JSON (ID, mode, protocol, pinned runner blob, public certificate); title: `Tarot draw request D2-...`. No personal information, plaintext, scores, or keys in the public issue.
- An issues/opened event loads the workflow from main. The worker checks owner identity, event, request schema and pinned runner; executes the unchanged V2 runner from the trusted code checkout, never executes files from the data ref.
- A distinct `draw-data-v3` branch is created with an empty tree before activation. Each request, issue binding and reservation commit is pushed and verified before RNG. Capture is encrypted and pushed/read back. A repeated issue uses the same capture; an unresolved reservation blocks retries and new IDs.
- Existing V2 request paths and historical proofs remain unchanged. No legacy files are migrated or overwritten.
- Pending issue events can be cancelled or delayed by GitHub concurrency; the private cross-transport inventory must reconcile all owner issues as well as all registered receipts before another request. A cancelled issue with no durable reservation is recoverable by the same ID; never issue a second ID.

## Mandatory activation gates (not performed)
1. Review candidate, create data-only branch, protect main against direct edits/deletions/force pushes and require separate authorized review for code changes. Verify integration cannot bypass protection; preserve owner-controlled maintenance. Prevent force pushes/deletions on data ref and verify branch authority and reconciliation. Never assume data branch is immutable solely because it uses Git.
2. Confirm GitHub's event access, owner-authored issue creation from the actual connector, and protective settings using a synthetic issue only. Ensure public issue body contains opaque data only. Retire old live workflow trigger only at the approved cutover; don't run two production paths in parallel.
3. Integrate private candidate verification and reconciliation adapters without altering canonical scoring. Pin the candidate worker and workflow blobs in private configuration. Bind returned issue number and immutable capture data commit to the original registration using append-only proof, and verify remote run, code and receipt. Test archive and presentation closure against synthetic fixtures.
4. Separately design the credentialed deterministic worker. **This draw workflow must never receive archive credentials.** A future secret must be an environment secret restricted to protected main and reviewed code, with no recurring manual approvals. Verify branch and workflow controls independently first. No repository-wide token on an unprotected public repository. A production archive write token is a distinct risk from read-only credential QA and requires explicit approval.
5. Only after isolated and synthetic QA passes, approved cutover and readback verification. Keep the former transport available only for recovery of existing IDs.

## Test evidence
Local unit tests use a temporary bare Git remote, fixture-only card sequences, ephemeral encryption certificates and no private archive. SystemRandom is patched to raise in all worker tests. Encrypted fixture round trip, same-ID receipt recovery, different issue rejection, invalid actor/local primary rejection, interrupted reservation blocking and foreign tree rejection verified. No live draws.

## Boundaries
The public workflow sees the owner's account, not independently authenticated chat intent. Automatic reconciliation exposes unaccounted executions but cannot independently prove a user requested each ID or that every result was displayed. A privileged owner can still change GitHub settings. No claim of absolute tamper prevention. Do not activate until separate controls and private integration are verified.

## Integration update
Primary V3 is disabled by default even when the workflow is on main. It requires the owner-configurable repository variable `PROTECTED_DRAW_V3_PRIMARY_ENABLED=true` AND a live check that main is protected and still points at the workflow's execution commit. Keep the variable absent during synthetic activation. This does not replace proper branch rules or enforce independent chat authorization. It avoids a live cutover merely by merging the candidate. No archive secret is needed for this stage.

Remote QA initialization uses a data-only root marker `draw-transport-v3-data.json` with exact schema and kind bytes, instead of an empty tree. No executable files or archive credentials are permitted on this branch.
