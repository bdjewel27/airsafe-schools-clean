## Purpose
<!-- Clearly describe the single problem solved or feature added by this PR -->

## Change Category (Atomic Scope)
- [ ] `feat` (New feature)
- [ ] `fix` (Bug fix)
- [ ] `security` (Secrets, auth, permissions, or hardening)
- [ ] `refactor` (Code cleanup without behavior change)
- [ ] `infra` / `docs` / `test`

## Commit Hygiene & Revertibility Checklist (P2-25 / P2-26)
- [ ] Unrelated features, bug fixes, and security fixes are in **separate atomic commits** (no mixed mega-commits).
- [ ] Every multi-file commit has a clear **Commit Body** explaining *Why*, *Changes*, and *Verification*.
- [ ] Each commit can be reviewed and reverted cleanly with `git revert <sha>`.

## Security & Verification Evidence (P2-24)
- [ ] `gitleaks git --log-opts="--all" --config=.gitleaks.toml` passed (`0` secrets/passwords/JWTs).
- [ ] Automated lint/unit/integration tests executed and attached below.
