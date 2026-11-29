import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';

const loadCommonJs = createRequire(__filename);
const { validateCommitMessage, classifyDomain } = loadCommonJs('../../../../scripts/check-commit-hygiene');
const { PATTERNS } = loadCommonJs('../../../../scripts/audit-git-secrets');

const repoRoot = path.resolve(__dirname, '../../../..');

describe('P2-24 / P2-25 / P2-26 Git Security & Atomic Commit Hygiene', () => {
  test('repository governance files (SECURITY.md, CODEOWNERS, CONTRIBUTING.md, .gitleaks.toml, workflows) exist with required rules', () => {
    expect(fs.existsSync(path.join(repoRoot, 'SECURITY.md'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, 'CODEOWNERS'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, 'CONTRIBUTING.md'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, '.gitmessage'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, '.githooks/commit-msg'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, '.github/pull_request_template.md'))).toBe(true);

    const secMd = fs.readFileSync(path.join(repoRoot, 'SECURITY.md'), 'utf8');
    expect(secMd).toContain('--log-opts="--all"');
    expect(secMd).toContain('Signed Commits');

    const codeowners = fs.readFileSync(path.join(repoRoot, 'CODEOWNERS'), 'utf8');
    expect(codeowners).toContain('@bdjewel27');
    expect(codeowners).toContain('/.gitleaks.toml');

    const gitleaksToml = fs.readFileSync(path.join(repoRoot, '.gitleaks.toml'), 'utf8');
    expect(gitleaksToml).toContain('airsafe-common-hardcoded-password');
    expect(gitleaksToml).toContain('airsafe-jwt-secret');

    const securityWorkflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/security.yml'), 'utf8');
    expect(securityWorkflow).toContain('--log-opts="--all"');
    expect(securityWorkflow).toContain('scripts/audit-git-secrets.js --ci-check');
    expect(securityWorkflow).toContain("tags: ['*']");
  });

  test('audit-git-secrets patterns include common passwords and JWT secret/token detection', () => {
    const names = PATTERNS.map((p: { name: string }) => p.name);
    expect(names).toContain('hardcoded_or_demo_passwords');
    expect(names).toContain('jwt_secrets_or_tokens');

    const jwtPattern = PATTERNS.find((p: { name: string }) => p.name === 'jwt_secrets_or_tokens');
    const re = new RegExp(jwtPattern.regex);
    expect(re.test('JWT_SECRET="mySuperLongJwtSecretValue123"')).toBe(true);
    const syntheticJwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiJ0ZXN0MTIzNDU2In0', 'sig123456789012'].join('.');
    expect(re.test(syntheticJwt)).toBe(true);
    expect(re.test('const x = process.env.JWT_SECRET')).toBe(false);
  });

  test('validateCommitMessage enforces conventional purpose header, body on multi-file commits, and single-domain separation', () => {
    const vague = validateCommitMessage('update', ['README.md'], 5);
    expect(vague.valid).toBe(false);

    const noBody = validateCommitMessage('fix(api): handle stale reading safely', ['a.ts', 'b.ts'], 40);
    expect(noBody.valid).toBe(false);

    const mixedDomains = validateCommitMessage(
      'feat(all): bundle everything\n\nWhy:\n- Mixed mobile, infra, and backend changes.',
      ['android/app/MainActivity.kt', 'infra/lib/api-stack.ts', 'services/api/src/index.ts'],
      80
    );
    expect(mixedDomains.valid).toBe(false);

    const cleanAtomic = validateCommitMessage(
      'security(repo): add full-ref Gitleaks rules and CODEOWNERS\n\nWhy:\n- Ensure tags and branches cannot leak JWT or demo passwords.',
      ['.gitleaks.toml', 'CODEOWNERS', 'SECURITY.md'],
      60
    );
    expect(cleanAtomic.valid).toBe(true);
    expect(classifyDomain('.gitleaks.toml')).toBe('governance');
  });
});
