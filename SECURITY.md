# Security Policy (`SECURITY.md`)

## Supported Versions
| Release / Branch | Security Updates | Status |
| :--- | :---: | :--- |
| `main` (`airsafe-schools-clean`) | Yes | Active clean submission mirror |
| `v1.0.0` (Nov 22 APK) | Superseded by `HEAD` fixes | Historical signed release |
| Legacy `bdjewel27/airsafe-schools` | Deprecated / Private | Pending ref/history purge ([`docs/legacy-repo-secret-audit.json`](docs/legacy-repo-secret-audit.json)) |

## Secret Hygiene & Zero-Credential Rules (Hard Gate 1)
1. **No Secrets in Git:** Database passwords, JWT signing secrets (`JWT_SECRET`, `MCP_JWT_SECRET`), AWS keys, OpenAI keys, demo user passwords, Android keystore passwords (`AIRSAFE_KEYSTORE_PASSWORD`, `AIRSAFE_KEY_PASSWORD`), or personal phone numbers/emails must never be committed to any branch, tag, or commit message.
2. **External Secret Stores:**
   - Runtime credentials and keys reside strictly in **AWS Secrets Manager** (`airsafe/demo-credentials`) and **AWS SSM Parameter Store** (`SecureString`).
   - CI release signing relies solely on GitHub Actions encrypted repository secrets (`AIRSAFE_KEYSTORE_PASSWORD`, `AIRSAFE_KEY_PASSWORD`) and fails closed when omitted.
3. **Multi-Ref Secret Scanning (`P2-24`):**
   - [`.github/workflows/security.yml`](.github/workflows/security.yml) and [`.github/workflows/ci.yml`](.github/workflows/ci.yml) execute Gitleaks with `--log-opts="--all"` across **all branches, tags, and commit history**, plus `scripts/audit-git-secrets.js` for common/weak password and JWT literal detection.
   - Local pre-push check:
     ```powershell
     gitleaks git --log-opts="--all" --config=.gitleaks.toml --redact
     gitleaks dir . --config=.gitleaks.toml --redact
     ```

## Signed Commits Policy
Contributors are strongly encouraged to sign commits cryptographically using SSH or GPG keys registered on GitHub (`Verified` commit badge):
```powershell
.\scripts\setup-signed-commits.ps1 -Format ssh
```
To enforce local signing once your key is configured:
```bash
git config --local commit.gpgsign true
```

## Reporting a Vulnerability
- **Do NOT open public GitHub issues** for suspected security vulnerabilities or exposed credentials.
- Report privately via **GitHub Private Vulnerability Reporting / Security Advisories**:
  `https://github.com/bdjewel27/airsafe-schools-clean/security/advisories/new`
- Include affected endpoint/file path, reproduction steps, and impact scope. Critical credential exposures trigger immediate AWS Secrets Manager / Cognito rotation.
