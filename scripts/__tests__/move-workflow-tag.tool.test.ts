import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT_PATH = path.join(import.meta.dirname, '..', 'move-workflow-tag.sh');
const WORKFLOW = 'code-quality-pnpm';
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW}-workflow.yaml`;
const TAG_V1 = `workflow/${WORKFLOW}-v1`;
const TAG_V2 = `workflow/${WORKFLOW}-v2`;

/** Paths that the hooks set up and the helpers read. */
const fixture = { gitConfigPath: '', keyDirectory: '', workspace: '' };

describe('move-workflow-tag.sh', () => {
  beforeAll(() => {
    fixture.keyDirectory = mkdtempSync(path.join(tmpdir(), 'move-workflow-tag-key-'));
    const keyPath = path.join(fixture.keyDirectory, 'signing-key');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', keyPath]);
    fixture.gitConfigPath = path.join(fixture.keyDirectory, 'gitconfig');
    writeFileSync(
      fixture.gitConfigPath,
      [
        '[user]',
        '  name = Test',
        '  email = test@example.com',
        `  signingKey = ${keyPath}`,
        '[gpg]',
        '  format = ssh',
        '[init]',
        '  defaultBranch = main',
        '',
      ].join('\n'),
    );
  });

  afterEach(() => {
    if (fixture.workspace !== '') rmSync(fixture.workspace, { force: true, recursive: true });
    fixture.workspace = '';
  });

  afterAll(() => {
    rmSync(fixture.keyDirectory, { force: true, recursive: true });
  });

  it('moves the signed pointer tag to the head of main and lists the commits that touch the workflow', () => {
    const repos = createRepos({});
    const previous = git(repos.remote, ['rev-parse', '--short', `refs/tags/${TAG_V1}^0`]);

    const result = runScript(repos.clone, 'y\n');

    expect(result.status).toBe(0);
    expect(readRemotePeel(repos.remote, TAG_V1)).toBe(readMainId(repos.remote));
    expect(git(repos.remote, ['cat-file', 'tag', TAG_V1])).toContain('-----BEGIN SSH SIGNATURE-----');
    const main = git(repos.remote, ['rev-parse', '--short', 'refs/heads/main']);
    const change = git(repos.remote, ['rev-parse', '--short', 'refs/heads/main~1']);
    expect(result.stdout).toContain(
      `Commits on origin/main since ${TAG_V1} that touch ${WORKFLOW_PATH}:\n${change} Change 0\n` +
        'The move also includes 1 commits that do not touch it.\n',
    );
    expect(result.stdout).toContain(
      `Confirm only if every commit above belongs in ${TAG_V1} and CHANGELOG.md lists it.\n`,
    );
    expect(result.stdout).toContain(`Move ${TAG_V1} from ${previous} to ${main}, locally and on origin? [y/N] `);
    expect(result.stdout).toContain(`${TAG_V1} now points to ${main}, locally and on origin (was ${previous}).\n`);
    expect(result.stdout + result.stderr).not.toContain('Updated tag');
  });

  it('when the changelog opens the next major, creates that tag and leaves the current one unchanged', () => {
    const repos = createRepos({ changelogMajors: [2, 1], kitMajor: 2 });
    const currentTagId = git(repos.remote, ['rev-parse', `refs/tags/${TAG_V1}`]);

    const result = runScript(repos.clone, 'y\n');

    expect(result.status).toBe(0);
    expect(readRemotePeel(repos.remote, TAG_V2)).toBe(readMainId(repos.remote));
    expect(git(repos.remote, ['rev-parse', `refs/tags/${TAG_V1}`])).toBe(currentTagId);
    const main = git(repos.remote, ['rev-parse', '--short', 'refs/heads/main']);
    expect(result.stdout).toContain(`Create ${TAG_V2} at ${main}, locally and on origin? [y/N] `);
    expect(result.stdout).toContain(`${TAG_V2} now points to ${main}, locally and on origin.\n`);
  });

  it('creates the first pointer tag of a workflow that does not have one, without consulting the kit', () => {
    const repos = createRepos({ kitMajor: 7, name: 'other', pointerMajors: [] });

    const result = runScript(repos.clone, 'y\n', {}, 'other');

    expect(result.status).toBe(0);
    expect(readRemotePeel(repos.remote, 'workflow/other-v1')).toBe(readMainId(repos.remote));
  });

  it('when the tag already points to main, exits 0 without prompting', () => {
    const repos = createRepos({ commitsAfterTag: 0 });
    const tagsBefore = listRemoteTags(repos.remote);

    const result = runScript(repos.clone, '');

    expect(result.status).toBe(0);
    expect(listRemoteTags(repos.remote)).toBe(tagsBefore);
  });

  it.each([
    { answer: 'n\n', case: 'the confirmation is declined', error: 'Declined; no tag changed', options: {} },
    { answer: '', case: 'stdin ends before an answer', error: 'Declined; no tag changed', options: {} },
    { case: 'the workflow does not exist', error: 'does not exist at origin/main', options: {}, workflow: 'absent' },
    { case: 'the workflow name is invalid', error: 'Invalid workflow name', options: {}, workflow: 'Code_Quality' },
    {
      case: 'the workflow is not reusable',
      error: 'does not declare the workflow_call',
      options: { isReusable: false },
    },
    {
      case: 'the changelog lacks a section for the workflow',
      error: `lacks a '## workflow/${WORKFLOW}-v<N>' section`,
      options: { changelogMajors: [] },
    },
    {
      case: 'the changelog targets two majors ahead',
      error: `expected ${TAG_V1} or ${TAG_V2}`,
      options: { changelogMajors: [3, 1], kitMajor: 3 },
    },
    {
      case: 'the changelog targets an older major',
      error: `the current major on origin is ${TAG_V2}`,
      options: { pointerMajors: [1, 2] },
    },
    {
      case: 'a workflow without a tag targets a major above 1',
      error: `expected ${TAG_V1}`,
      options: { changelogMajors: [2], kitMajor: 2, pointerMajors: [] },
    },
    { case: 'the kit targets another major', error: 'The kit targets v2', options: { kitMajor: 2 } },
    {
      case: 'main does not descend from the tag to move',
      error: 'does not descend from',
      options: { tagOffMain: true },
    },
    {
      case: 'main does not descend from the tag before a new major',
      error: 'does not descend from',
      options: { changelogMajors: [2, 1], kitMajor: 2, tagOffMain: true },
    },
  ])(
    'if $case, exits non-zero and leaves the remote tags unchanged',
    ({ answer = 'y\n', error, options, workflow }) => {
      const repos = createRepos(options);
      const tagsBefore = listRemoteTags(repos.remote);

      const result = runScript(repos.clone, answer, {}, workflow);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(error);
      expect(listRemoteTags(repos.remote)).toBe(tagsBefore);
    },
  );

  it('leaves the bare major tag where it was when it moves the pointer tag', () => {
    const repos = createRepos({});
    const bareTagId = git(repos.remote, ['rev-parse', 'refs/tags/v1']);

    expect(runScript(repos.clone, 'y\n').status).toBe(0);
    expect(git(repos.remote, ['rev-parse', 'refs/tags/v1'])).toBe(bareTagId);
  });

  it('if the local tag is rewritten after its creation, exits 1 without pushing', () => {
    const repos = createRepos({});
    const tagsBefore = listRemoteTags(repos.remote);
    // Resets the new tag to its previous object as soon as the script creates it, standing in for a concurrent
    // `git fetch --tags --force`. The variable stops the hook's own `update-ref` from firing it again.
    const hookPath = path.join(repos.clone, '.git', 'hooks', 'reference-transaction');
    writeFileSync(
      hookPath,
      [
        '#!/bin/sh',
        '[ "$1" = committed ] || exit 0',
        '[ -n "$REWRITE_DONE" ] && exit 0',
        'while read -r old new ref; do',
        '  if [ "$ref" = refs/tags/workflow/code-quality-pnpm-v1 ] && [ "$(git rev-parse "$new^{commit}")" = "$EXPECTED_MAIN" ]; then',
        '    REWRITE_DONE=1 git update-ref "$ref" "$old"',
        '  fi',
        'done',
        '',
      ].join('\n'),
    );
    chmodSync(hookPath, 0o755);

    const result = runScript(repos.clone, 'y\n', { EXPECTED_MAIN: readMainId(repos.remote) });

    expect(result.status).toBe(1);
    expect(listRemoteTags(repos.remote)).toBe(tagsBefore);
  });

  it('if the remote tag moves while the script waits at the prompt, exits 1 and keeps the remote value', async () => {
    const repos = createRepos({});
    const concurrentId = readMainId(repos.remote);

    const status = await runScriptAtPrompt(repos.clone, () => {
      git(repos.remote, ['update-ref', `refs/tags/${TAG_V1}`, concurrentId]);
    });

    expect(status).toBe(1);
    expect(git(repos.remote, ['rev-parse', `refs/tags/${TAG_V1}`])).toBe(concurrentId);
  });
});

// region | Helpers

interface RepoOptions {
  changelogMajors?: number[];
  commitsAfterTag?: number;
  isReusable?: boolean;
  kitMajor?: number;
  name?: string;
  pointerMajors?: number[];
  tagOffMain?: boolean;
}

/**
 * Builds a bare remote seeded with the kit, the changelog, the workflow, a bare `v1` tag, and the workflow's pointer
 * tags, and a clone of it. Each commit after the tags touches the workflow, and one last commit does not.
 */
function createRepos({
  changelogMajors = [1],
  commitsAfterTag = 1,
  isReusable = true,
  kitMajor = 1,
  name = WORKFLOW,
  pointerMajors = [1],
  tagOffMain = false,
}: RepoOptions): { clone: string; remote: string } {
  const workspace = mkdtempSync(path.join(tmpdir(), 'move-workflow-tag-'));
  fixture.workspace = workspace;
  const remote = path.join(workspace, 'remote.git');
  const seed = path.join(workspace, 'seed');
  const clone = path.join(workspace, 'clone');
  const workflowPath = `.github/workflows/${name}-workflow.yaml`;
  git(workspace, ['init', '--quiet', '--bare', remote]);
  git(workspace, ['init', '--quiet', seed]);

  writeSeedFile(seed, '.readyup/kits/default.ts', `const CODE_QUALITY_TARGET_MAJOR = ${String(kitMajor)};\n`);
  writeSeedFile(
    seed,
    'CHANGELOG.md',
    changelogMajors.map((major) => `## workflow/${name}-v${String(major)}\n`).join('\n'),
  );
  writeSeedFile(seed, workflowPath, `on:\n  ${isReusable ? 'workflow_call' : 'push'}:\n`);
  commit(seed, 'Initial');
  git(seed, ['tag', '--annotate', '--message', 'v1', 'v1']);

  if (tagOffMain) {
    git(seed, ['checkout', '--quiet', '--detach']);
    commit(seed, 'Side');
  }
  for (const major of pointerMajors) {
    const tag = `workflow/${name}-v${String(major)}`;
    git(seed, ['tag', '--annotate', '--message', tag, tag]);
  }
  if (tagOffMain) git(seed, ['checkout', '--quiet', 'main']);
  for (let index = 0; index < commitsAfterTag; index++) {
    writeSeedFile(seed, workflowPath, `on:\n  ${isReusable ? 'workflow_call' : 'push'}:\n# ${String(index)}\n`);
    commit(seed, `Change ${String(index)}`);
  }
  if (commitsAfterTag > 0) commit(seed, 'Unrelated');

  git(seed, ['push', '--quiet', remote, 'main', '--tags']);
  git(workspace, ['clone', '--quiet', remote, clone]);
  return { clone, remote };
}

/** Commits every change in the seed repository, allowing a commit without changes. */
function commit(cwd: string, message: string): void {
  git(cwd, ['add', '--all']);
  git(cwd, ['commit', '--quiet', '--allow-empty', '--message', message]);
}

/** Runs git under the fixture's global config and returns its trimmed stdout. */
function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: buildEnv() }).trim();
}

/** Returns the process environment with git pointed at the fixture's global config. */
function buildEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, GIT_CONFIG_GLOBAL: fixture.gitConfigPath, ...extra };
}

/** Returns every tag ref on the remote with its object ID. */
function listRemoteTags(remote: string): string {
  return git(remote, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags']);
}

/** Returns the commit at the head of the remote's main. */
function readMainId(remote: string): string {
  return git(remote, ['rev-parse', 'refs/heads/main']);
}

/** Returns the commit that a remote tag names. */
function readRemotePeel(remote: string, tag: string): string {
  return git(remote, ['rev-parse', `refs/tags/${tag}^0`]);
}

/** Runs the script in the clone for a workflow with the given stdin, capturing its output. */
function runScript(cwd: string, input: string, extraEnv: Record<string, string> = {}, name = WORKFLOW) {
  return spawnSync(SCRIPT_PATH, [name], { cwd, encoding: 'utf8', env: buildEnv(extraEnv), input });
}

/** Runs the script in the clone, calls `atPrompt` once the confirmation prompt appears, then answers yes. */
function runScriptAtPrompt(cwd: string, atPrompt: () => void): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(SCRIPT_PATH, [WORKFLOW], { cwd, env: buildEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    let hasAnswered = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (hasAnswered || !output.includes('[y/N]')) return;
      hasAnswered = true;
      atPrompt();
      child.stdin.end('y\n');
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
}

/** Writes a file under the seed repository, creating its directories. */
function writeSeedFile(seed: string, relativePath: string, content: string): void {
  const filePath = path.join(seed, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

// endregion | Helpers
