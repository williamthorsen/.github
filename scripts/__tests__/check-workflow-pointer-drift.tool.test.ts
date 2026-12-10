import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createGitAdapter } from '../check-workflow-pointer-drift.ts';

const AUDIT_PATH = '.github/workflows/audit-workflow.yaml';
const AUDIT_TAG = 'workflow/audit-v1';
const SCRIPT_PATH = path.join(import.meta.dirname, '..', 'check-workflow-pointer-drift.ts');

/** The fixture repository and the SHAs of its commits that touch the audit workflow. */
interface DriftRepo {
  dir: string;
  firstSha: string;
  onceSha: string;
  twiceSha: string;
}

const fixture = { repo: { dir: '', firstSha: '', onceSha: '', twiceSha: '' } satisfies DriftRepo, scratch: '' };

describe('check-workflow-pointer-drift.ts', () => {
  beforeAll(() => {
    fixture.scratch = mkdtempSync(path.join(tmpdir(), 'pointer-drift-'));
    fixture.repo = buildDriftRepo(path.join(fixture.scratch, 'repo'));
  });

  afterAll(() => {
    rmSync(fixture.scratch, { force: true, recursive: true });
  });

  describe(createGitAdapter, () => {
    it('lists the tags under `workflow/` by short name, ignoring tags outside that namespace', () => {
      const { repo } = fixture;
      expect(createGitAdapter(repo.dir).listPointerTags()).toStrictEqual([AUDIT_TAG]);
    });

    it('reports whether a file exists in the tree of a ref', () => {
      const { repo } = fixture;
      const git = createGitAdapter(repo.dir);

      expect(git.isPresentAt('main', AUDIT_PATH)).toBe(true);
      expect(git.isPresentAt('main', '.github/workflows/absent-workflow.yaml')).toBe(false);
    });

    it('lists the selected commits that touch a file newest first, as `<short sha> <subject>`', () => {
      const { repo } = fixture;
      const git = createGitAdapter(repo.dir);

      expect(git.listCommitsTouching(['main', `^${AUDIT_TAG}`], AUDIT_PATH)).toStrictEqual([
        `${shortSha(repo, repo.twiceSha)} Change audit twice`,
        `${shortSha(repo, repo.onceSha)} Change audit once`,
      ]);
      expect(git.listCommitsTouching(['main', `^${AUDIT_TAG}`, `^${repo.onceSha}`], AUDIT_PATH)).toStrictEqual([
        `${shortSha(repo, repo.twiceSha)} Change audit twice`,
      ]);
      expect(git.listCommitsTouching(['main', '^main'], AUDIT_PATH)).toStrictEqual([]);
    });

    it('reports whether a revision names a commit, peeling an annotated tag', () => {
      const { repo } = fixture;
      const git = createGitAdapter(repo.dir);

      expect(git.resolvesToCommit(repo.firstSha)).toBe(true);
      expect(git.resolvesToCommit(AUDIT_TAG)).toBe(true);
      expect(git.resolvesToCommit('deadbeef')).toBe(false);
    });
  });

  describe('the command', () => {
    it('fails on a drifted tag and an invalid holds file, and writes the report to stdout and the job summary', () => {
      const { repo } = fixture;
      writeFile(repo.dir, '.config/workflow-pointer-holds.json', '[{ "tag": ');
      const summaryPath = path.join(fixture.scratch, 'summary.md');

      const result = spawnSync(process.execPath, [SCRIPT_PATH, 'main'], {
        cwd: repo.dir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain('- ❌ `workflow/audit-v1` lacks 2 commit(s) that touch its workflow:');
      expect(result.stdout).toContain('- The holds file is not valid JSON: SyntaxError');
      expect(readFileSync(summaryPath, 'utf8')).toBe(result.stdout);
    });
  });
});

// region | Helpers

/**
 * Builds a repository on `main` in which `workflow/audit-v1` (annotated) and a tag outside `workflow/` point to the
 * audit workflow's first commit, followed by two commits that touch the workflow and one that does not.
 */
function buildDriftRepo(dir: string): DriftRepo {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '--initial-branch=main']);
  git(dir, ['config', 'user.email', 'fixture@example.com']);
  git(dir, ['config', 'user.name', 'Fixture']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'tag.gpgsign', 'false']);

  const firstSha = commitFile(dir, AUDIT_PATH, 'first');
  git(dir, ['tag', '--annotate', AUDIT_TAG, '--message', AUDIT_TAG]);
  git(dir, ['tag', 'audit-workflow-v1']);
  const onceSha = commitFile(dir, AUDIT_PATH, 'second', 'Change audit once');
  const twiceSha = commitFile(dir, AUDIT_PATH, 'third', 'Change audit twice');
  commitFile(dir, 'README.md', 'unrelated');

  return { dir, firstSha, onceSha, twiceSha };
}

/** Writes `content` to `filePath`, commits it, and returns the commit's SHA. */
function commitFile(dir: string, filePath: string, content: string, message = `Write ${filePath}`): string {
  writeFile(dir, filePath, `${content}\n`);
  git(dir, ['add', '--all']);
  git(dir, ['commit', '--message', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

/** Runs git in `dir` and returns its trimmed stdout. */
function git(dir: string, args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Returns the abbreviation that git uses for `sha` in the fixture repository. */
function shortSha(repo: DriftRepo, sha: string): string {
  return git(repo.dir, ['rev-parse', '--short', sha]);
}

/** Writes `content` to `filePath` under `dir`, creating its parent directories. */
function writeFile(dir: string, filePath: string, content: string): void {
  const target = path.join(dir, filePath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

// endregion | Helpers
