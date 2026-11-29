#!/usr/bin/env node
/**
 * AirSafe Schools - Atomic Commit & Message Hygiene Checker (P2-25 / P2-26)
 *
 * Usage:
 *   node scripts/check-commit-hygiene.js --msg-file .git/COMMIT_EDITMSG
 *   node scripts/check-commit-hygiene.js --range origin/main..HEAD
 */

const { execFileSync } = require('child_process');
const fs = require('fs');

const ALLOWED_TYPES = ['feat', 'fix', 'security', 'refactor', 'test', 'infra', 'docs', 'ci', 'chore', 'build', 'revert'];
const HEADER_REGEX = new RegExp(`^(${ALLOWED_TYPES.join('|')})(\\([a-z0-9._/-]+\\))?:\\s+(.+)$`);
const VAGUE_SUBJECTS = new Set(['wip', 'update', 'updates', 'fix', 'bug fix', 'changes', 'final', 'misc', 'cleanup', 'test']);

function classifyDomain(filePath) {
  const f = String(filePath || '').replace(/\\/g, '/');
  if (f.startsWith('android/')) return 'android';
  if (f.startsWith('services/api/')) return 'api';
  if (f.startsWith('services/poller/')) return 'poller';
  if (f.startsWith('services/mcp/') || f.startsWith('mcp/')) return 'mcp';
  if (f.startsWith('infra/')) return 'infra';
  if (f.startsWith('shared/')) return 'shared';
  if (f.startsWith('evals/')) return 'evals';
  if (f.startsWith('loadtest/')) return 'loadtest';
  if (f.startsWith('simulator/')) return 'simulator';
  if (f.startsWith('docs/') || f.endsWith('.md')) return 'docs';
  if (f.startsWith('.github/') || f.startsWith('.githooks/') || f === '.gitleaks.toml' || f === 'CODEOWNERS') return 'governance';
  if (f.startsWith('scripts/')) return 'scripts';
  return 'root';
}

function validateCommitMessage(rawMessage, changedFiles = [], changedLines = 0) {
  const errors = [];
  const warnings = [];

  const nonCommentLines = String(rawMessage || '')
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith('#'));

  const subject = (nonCommentLines[0] || '').trim();
  const bodyLines = nonCommentLines.slice(1).join('\n').trim();

  if (!subject) {
    errors.push('Commit subject line cannot be empty.');
    return { valid: false, errors, warnings };
  }

  if (subject.startsWith('Merge ') || subject.startsWith('Revert ')) {
    return { valid: true, errors, warnings };
  }

  const match = HEADER_REGEX.exec(subject);
  if (!match) {
    errors.push(
      `Commit header must follow "<type>(<scope>): <description>" using one of [${ALLOWED_TYPES.join(', ')}]. Found: "${subject}"`
    );
  } else {
    const desc = match[3].trim();
    if (desc.length < 8) {
      errors.push(`Commit description is too short (${desc.length} chars); clearly explain intent (>= 8 chars).`);
    }
    if (VAGUE_SUBJECTS.has(desc.toLowerCase())) {
      errors.push(`Commit description "${desc}" is too vague. State exact feature/fix/security purpose.`);
    }
  }

  if (subject.length > 100) {
    errors.push(`Commit subject exceeds 100 chars (${subject.length}). Keep header concise and put details in body.`);
  }

  const needsBody = changedFiles.length > 1 || changedLines > 25;
  if (needsBody && bodyLines.length < 15) {
    errors.push(
      `Multi-file or non-trivial commit (${changedFiles.length} file(s), ~${changedLines} lines) requires an explanatory Commit Body (>= 15 chars).`
    );
  }

  const domains = Array.from(new Set(changedFiles.map(classifyDomain).filter((d) => d !== 'docs' && d !== 'root')));
  const allowsMixed = /\[(mixed-allow|atomic-override)\]/i.test(rawMessage);
  if (domains.length > 2 && !allowsMixed) {
    errors.push(
      `Commit mixes ${domains.length} unrelated code domains (${domains.join(', ')}). Split into separate atomic commits for easy review & revert.`
    );
  }

  if (changedFiles.length > 35 && !allowsMixed) {
    warnings.push(`Large commit warning: touches ${changedFiles.length} files. Consider splitting into smaller logical commits.`);
  }

  return { valid: errors.length === 0, errors, warnings, domains };
}

function getStagedStats() {
  const filesOut = execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim();
  const files = filesOut ? filesOut.split(/\r?\n/).filter(Boolean) : [];
  const numstatOut = execFileSync('git', ['diff', '--cached', '--numstat'], { encoding: 'utf8' }).trim();
  let lines = 0;
  for (const row of numstatOut ? numstatOut.split(/\r?\n/) : []) {
    const parts = row.split('\t');
    lines += (Number(parts[0]) || 0) + (Number(parts[1]) || 0);
  }
  return { files, lines };
}

function checkRange(range) {
  const logOut = execFileSync('git', ['log', '--format=%H', range], { encoding: 'utf8' }).trim();
  const shas = logOut ? logOut.split(/\r?\n/).filter(Boolean) : [];
  let failed = false;
  for (const sha of shas) {
    const msg = execFileSync('git', ['show', '-s', '--format=%B', sha], { encoding: 'utf8' });
    const filesOut = execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', sha], { encoding: 'utf8' }).trim();
    const files = filesOut ? filesOut.split(/\r?\n/).filter(Boolean) : [];
    const numstat = execFileSync('git', ['show', '--numstat', '--format=', sha], { encoding: 'utf8' }).trim();
    let lines = 0;
    for (const row of numstat ? numstat.split(/\r?\n/) : []) {
      const p = row.split('\t');
      lines += (Number(p[0]) || 0) + (Number(p[1]) || 0);
    }
    const res = validateCommitMessage(msg, files, lines);
    if (!res.valid) {
      failed = true;
      console.error(`[FAIL] Commit ${sha.slice(0, 8)} violated atomic commit hygiene:`);
      for (const e of res.errors) console.error(`  - ${e}`);
    } else {
      console.log(`[PASS] Commit ${sha.slice(0, 8)} (${files.length} files, ${lines} lines)`);
    }
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  const msgIdx = process.argv.indexOf('--msg-file');
  const rangeIdx = process.argv.indexOf('--range');
  if (msgIdx >= 0 && process.argv[msgIdx + 1]) {
    const msg = fs.readFileSync(process.argv[msgIdx + 1], 'utf8');
    const staged = getStagedStats();
    const res = validateCommitMessage(msg, staged.files, staged.lines);
    for (const w of res.warnings) console.warn(`[WARN] ${w}`);
    if (!res.valid) {
      for (const e of res.errors) console.error(`[COMMIT HYGIENE ERROR] ${e}`);
      process.exit(1);
    }
  } else if (rangeIdx >= 0 && process.argv[rangeIdx + 1]) {
    checkRange(process.argv[rangeIdx + 1]);
  } else {
    console.log('Usage: node scripts/check-commit-hygiene.js (--msg-file <path> | --range <base..head>)');
  }
}

module.exports = { validateCommitMessage, classifyDomain };
