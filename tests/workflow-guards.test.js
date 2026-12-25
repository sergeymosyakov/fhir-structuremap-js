// Workflows that act with rights: what Dependabot may merge alone, and what the release publish job runs.
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('dependabot auto-merge', () => {
  const wf = read('.github/workflows/dependabot-automerge.yml');
  const script = wf.slice(wf.indexOf('run: |\n') + 'run: |\n'.length).replace(/^ {10}/gm, '');
  const tooling = wf.match(/TOOLING: "([^"]+)"/)[1];

  // Runs the step's script with a stub `gh`; true when it asked for auto-merge.
  const merges = (UPDATE_TYPE, ECOSYSTEM, NAMES) => {
    const dir = mkdtempSync(join(tmpdir(), 'automerge-'));
    try {
      writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "$@" > "$(dirname "$0")/called"\n');
      chmodSync(join(dir, 'gh'), 0o755);
      execFileSync('bash', ['-e', '-c', script], {
        env: { PATH: `${dir}:${process.env.PATH}`, UPDATE_TYPE, ECOSYSTEM, NAMES, TOOLING: tooling, PR_URL: 'url' },
      });
      return existsSync(join(dir, 'called'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const patch = 'version-update:semver-patch';

  it('lists no library a consumer runs', () => {
    const { peerDependencies = {}, dependencies = {} } = JSON.parse(read('package.json'));
    const shipped = Object.keys({ ...peerDependencies, ...dependencies });
    expect(shipped.length).toBeGreaterThan(0);
    expect(tooling.split(' ').filter((name) => shipped.includes(name))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('merges a patch or minor update of npm tooling', () => {
    expect(merges(patch, 'npm_and_yarn', 'eslint')).toBe(true);
    expect(merges('version-update:semver-minor', 'npm_and_yarn', 'vitest, @vitest/coverage-v8')).toBe(true);
  });

  it.skipIf(process.platform === 'win32').each([
    ['an action, patch', patch, 'github_actions', 'actions/checkout'],
    ['an action named like tooling', patch, 'github_actions', 'eslint'],
    ['a peer library', patch, 'npm_and_yarn', 'fhirpath'],
    ['tooling grouped with another package', patch, 'npm_and_yarn', 'eslint, minimatch'],
    ['a major update', 'version-update:semver-major', 'npm_and_yarn', 'eslint'],
    ['no names', patch, 'npm_and_yarn', ''],
  ])('leaves %s for a person', (_, type, ecosystem, names) => {
    expect(merges(type, ecosystem, names)).toBe(false);
  });
});

describe('release workflow', () => {
  const wf = read('.github/workflows/release.yml');
  const publish = wf.slice(wf.indexOf('\n  publish:'));

  const verify = wf.slice(wf.indexOf('\n  verify:'), wf.indexOf('\n  publish:'));

  it('lints and tests every normal release, from main only, forgiving nothing', () => {
    expect(verify).toContain("\n    if: github.ref == 'refs/heads/main'\n");
    for (const command of ['npm run lint', 'npx vitest run']) {
      expect(verify).toContain(`      - run: ${command}\n        if: \${{ !inputs.npm_only }}\n`);
    }
    expect(wf).not.toContain('continue-on-error');
  });

  it('republishes only the files that were tagged', () => {
    expect(verify).toContain('git diff --quiet "$TAG" HEAD -- src package.json README.md LICENSE || {');
    const { files } = JSON.parse(read('package.json'));
    expect(files).toEqual(['src']);
  });

  it('publishes only after verify, and only verify installs dependencies', () => {
    expect(publish).toContain('needs: verify');
    expect(publish).not.toMatch(/npm (ci|install|i|add|exec)\b|\bnpx |\byarn\b|\bpnpm\b|cache:/);
    expect(publish.slice(0, publish.indexOf('steps:'))).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
  });

  it('gives write and OIDC rights to the publish job alone', () => {
    const before = wf.slice(0, wf.indexOf('\n  publish:'));
    expect(before).not.toMatch(/: write/);
    expect(publish).toContain('id-token: write');
  });
});
