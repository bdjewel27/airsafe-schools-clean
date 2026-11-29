# Contributing & Atomic Commit Guide (`CONTRIBUTING.md`)

To keep the repository easy to review, audit, and safely revert (`P2-25` & `P2-26`), every change must follow our **Atomic Commit Structure**:

## 1. Separate Concerns into Distinct Commits
Never bundle unrelated work into one large commit:
- **`feat(<scope>)`**: New feature or user-facing capability (`feat(assistant): ...`).
- **`fix(<scope>)`**: Bug fix (`fix(trends): ...`).
- **`security(<scope>)`**: Auth, secrets, permissions, Gitleaks, or vulnerability fixes (`security(auth): ...`).
- **`refactor(<scope>)`**: Code cleanup or structural split without behavior change.
- **`test(<scope>)`**: Adding or updating unit/UI/integration tests.
- **`infra(<scope>)`**: AWS CDK stacks, Lambda config, or GitHub Actions CI workflows.
- **`docs(<scope>)`**: Documentation, evidence logs, ADRs, or screenshots.

Keep each commit focused on a **single domain** (`android`, `services/api`, `services/poller`, `infra`, `docs`, etc.) so a single `git revert <sha>` rolls back cleanly without collateral impact.

## 2. Commit Message Format & Mandatory Body
Use our commit template ([`.gitmessage`](.gitmessage)):
```text
<type>(<scope>): <concise purpose-driven summary in imperative mood>

Why:
- Explain the root cause or problem solved (mandatory when modifying >1 file).

Changes:
- Bullet list of logical changes included in this atomic commit.

Verification & Revert:
- Exact tests/commands run and whether this commit can be reverted independently.
```
Enforced automatically by [`.githooks/commit-msg`](.githooks/commit-msg) and [`scripts/check-commit-hygiene.js`](scripts/check-commit-hygiene.js):
- Activate local hooks & template once per clone:
  ```bash
  git config --local core.hooksPath .githooks
  git config --local commit.template .gitmessage
  ```

## 3. Signed Commits (`P2-24`)
Configure local SSH or GPG commit signing using [`scripts/setup-signed-commits.ps1`](scripts/setup-signed-commits.ps1) and register your public key on GitHub (`Settings -> SSH and GPG keys -> Signing Key`) so commits show **Verified**.
