import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const WORKFLOW_PATH = path.join(import.meta.dirname, '..', '.github', 'workflows', 'code-quality-pnpm-workflow.yaml');

const VERSION = '0.11.0';

type Extension = 'gz' | 'xz';

/** A scripted reply of the mock release server: an HTTP status, or a connection closed without a response. */
type Reply = number | 'reset';

/** GNU tar runs xz to read a .tar.xz, so the cases that extract one need it on the host. */
const HAS_XZ = resolveTool('xz') !== undefined;

/** The state that the mock release server serves, reset before each test. */
const releases: {
  available: Record<Extension, boolean>;
  replies: Record<Extension, Reply[]>;
  requests: Extension[];
} = { available: { gz: true, xz: true }, replies: { gz: [], xz: [] }, requests: [] };

const fixture: {
  archives: Partial<Record<Extension, Buffer>>;
  noXzPath: string;
  releasesUrl: string;
  root: string;
  script: string;
  server?: Server;
  shimPath: string;
  workspace: string;
} = { archives: {}, noXzPath: '', releasesUrl: '', root: '', script: '', shimPath: '', workspace: '' };

describe('code-quality-pnpm-workflow.yaml: Install shellcheck', () => {
  beforeAll(async () => {
    fixture.script = readInstallStepScript();
    fixture.root = mkdtempSync(path.join(tmpdir(), 'shellcheck-install-'));
    fixture.shimPath = writeGnuOptionShims(path.join(fixture.root, 'shims'));
    fixture.noXzPath = linkToolsExceptXz(path.join(fixture.root, 'no-xz'));
    fixture.archives = buildArchives(path.join(fixture.root, 'archives'));
    const server = createServer(serveRelease);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    fixture.server = server;
    fixture.releasesUrl = `http://127.0.0.1:${getPort(server.address())}`;
  });

  beforeEach(() => {
    releases.available = { gz: true, xz: true };
    releases.replies = { gz: [], xz: [] };
    releases.requests = [];
    fixture.workspace = mkdtempSync(path.join(fixture.root, 'workspace-'));
  });

  afterEach(() => {
    rmSync(fixture.workspace, { force: true, recursive: true });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => fixture.server?.close(() => resolve()));
    rmSync(fixture.root, { force: true, recursive: true });
  });

  it('when the .tar.gz asset exists, installs from it alone', async () => {
    const result = await runScript();

    expectInstalled(result);
    expect(releases.requests).toStrictEqual(['gz']);
  });

  it.skipIf(!HAS_XZ)('when the .tar.gz asset is not found, installs from .tar.xz', async () => {
    releases.available.gz = false;

    const result = await runScript();

    expectInstalled(result);
    expect(releases.requests).toStrictEqual(['gz', 'xz']);
  });

  it('if the .tar.gz request fails with a status other than 404, fails with the status without requesting .tar.xz', async () => {
    releases.replies.gz = [403];

    const result = await runScript();

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::');
    expect(result.stdout).toContain('HTTP 403');
    expect(releases.requests).toStrictEqual(['gz']);
  });

  it('if the .tar.gz connection keeps closing, fails with the curl error without requesting .tar.xz', async () => {
    releases.replies.gz = ['reset', 'reset', 'reset', 'reset'];

    const result = await runScript();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('curl:');
    expect(releases.requests).toStrictEqual(['gz', 'gz', 'gz', 'gz']);
  });

  it.each<{ case: string; reply: Reply }>([
    { case: 'a 503', reply: 503 },
    { case: 'a closed connection', reply: 'reset' },
  ])('when the .tar.gz request meets $case once, retries and installs', async ({ reply }) => {
    releases.replies.gz = [reply];

    const result = await runScript();

    expectInstalled(result);
    expect(releases.requests).toStrictEqual(['gz', 'gz']);
  });

  it.skipIf(!HAS_XZ)('when the .tar.xz connection closes once, retries and installs', async () => {
    releases.available.gz = false;
    releases.replies.xz = ['reset'];

    const result = await runScript();

    expectInstalled(result);
    expect(releases.requests).toStrictEqual(['gz', 'xz', 'xz']);
  });

  it('if the fallback needs xz and the runner lacks it, fails naming xz and the version', async () => {
    releases.available.gz = false;

    const result = await runScript({ PATH: fixture.noXzPath });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`::error::shellcheck ${VERSION} publishes only .tar.xz, and this runner lacks xz.`);
    expect(releases.requests).toStrictEqual(['gz', 'xz']);
  });

  it('if the release has neither asset, fails with the .tar.xz status, even on a runner that lacks xz', async () => {
    releases.available = { gz: false, xz: false };

    const result = await runScript({ PATH: fixture.noXzPath });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::Downloading ');
    expect(result.stdout).toContain('.tar.xz failed with HTTP 404.');
    expect(result.stdout).not.toContain('lacks xz');
    expect(releases.requests).toStrictEqual(['gz', 'xz']);
  });
});

// region | Helpers

/** Asserts that a value is a plain object and returns it. */
function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected ${label} to be a mapping`);
  }
  return Object.fromEntries(Object.entries(value));
}

/** Builds the release's archives, each holding a stand-in shellcheck that prints the version line. */
function buildArchives(directory: string): Partial<Record<Extension, Buffer>> {
  const binaryDirectory = path.join(directory, `shellcheck-v${VERSION}`);
  mkdirSync(binaryDirectory, { recursive: true });
  const binary = path.join(binaryDirectory, 'shellcheck');
  writeFileSync(binary, `#!/bin/sh\necho 'version: ${VERSION}'\n`);
  chmodSync(binary, 0o755);
  const archives: Partial<Record<Extension, Buffer>> = {};
  const extensions: Extension[] = HAS_XZ ? ['gz', 'xz'] : ['gz'];
  for (const extension of extensions) {
    const file = path.join(directory, `shellcheck.tar.${extension}`);
    const format = extension === 'gz' ? '--gzip' : '--xz';
    const result = spawnSync('tar', [
      '--create',
      format,
      '--file',
      file,
      '--directory',
      directory,
      `shellcheck-v${VERSION}`,
    ]);
    if (result.status !== 0) throw new Error(`tar failed to build the .tar.${extension}: ${result.stderr.toString()}`);
    archives[extension] = readFileSync(file);
  }
  // The missing-xz case downloads the .tar.xz without extracting it, so any bytes stand in for it.
  archives.xz ??= Buffer.from('not an archive');
  return archives;
}

/** Returns the PATH under which the script runs: the shims, when the host needs them, ahead of the test's own. */
function buildPath(): string {
  const inherited = process.env['PATH'] ?? '';
  return fixture.shimPath === '' ? inherited : `${fixture.shimPath}${path.delimiter}${inherited}`;
}

/** Asserts that the script exited 0 after installing the release and printing its version. */
function expectInstalled(result: { status: number | null; stderr: string; stdout: string }): void {
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(`version: ${VERSION}`);
  expect(existsSync(path.join(fixture.workspace, '.local', 'bin', 'shellcheck'))).toBe(true);
  expect(readFileSync(path.join(fixture.workspace, 'github-path'), 'utf8')).toBe(
    `${path.join(fixture.workspace, '.local', 'bin')}\n`,
  );
}

/** Returns the port on which a listening server accepts connections. */
function getPort(address: string | AddressInfo | null): number {
  if (address === null || typeof address === 'string') throw new TypeError('Expected a TCP address');
  return address.port;
}

/** Fills a directory with links to every tool that the script runs except xz, and returns it as a PATH. */
function linkToolsExceptXz(directory: string): string {
  mkdirSync(directory, { recursive: true });
  for (const tool of ['curl', 'gzip', 'install', 'mkdir', 'tar']) {
    const target = resolveTool(tool, buildPath());
    if (target === undefined) throw new Error(`Expected ${tool} on PATH`);
    symlinkSync(target, path.join(directory, tool));
  }
  return directory;
}

/** Returns the run script of the job's "Install shellcheck" step. */
function readInstallStepScript(): string {
  const workflow = assertRecord(parse(readFileSync(WORKFLOW_PATH, 'utf8')), 'the workflow');
  const jobs = assertRecord(workflow['jobs'], 'jobs');
  const steps = Object.values(jobs).flatMap((job) => {
    const jobSteps = assertRecord(job, 'a job')['steps'];
    return Array.isArray(jobSteps) ? jobSteps.map((entry) => assertRecord(entry, 'a step')) : [];
  });
  const script = steps.find((step) => step['name'] === 'Install shellcheck')?.['run'];
  if (typeof script !== 'string' || script.trim() === '') throw new Error('Expected the step to have a script');
  return script;
}

/** Returns the absolute path of a tool on a PATH, or `undefined` when the PATH lacks it. */
function resolveTool(name: string, searchPath = process.env['PATH'] ?? ''): string | undefined {
  const result = spawnSync('/bin/sh', ['-c', `command -v ${name}`], { env: { PATH: searchPath } });
  const resolved = result.stdout.toString().trim();
  return result.status === 0 && resolved !== '' ? resolved : undefined;
}

/** Runs the step's script as GitHub runs a bash step, with the environment that the runner and the workflow set. */
async function runScript(overrides: Record<string, string> = {}) {
  const scriptPath = path.join(fixture.workspace, 'install.sh');
  writeFileSync(scriptPath, fixture.script);
  const env = {
    GITHUB_PATH: path.join(fixture.workspace, 'github-path'),
    HOME: fixture.workspace,
    PATH: buildPath(),
    RUNNER_ARCH: 'X64',
    RUNNER_TEMP: fixture.workspace,
    SHELLCHECK_RELEASES_URL: fixture.releasesUrl,
    SHELLCHECK_VERSION: VERSION,
    ...overrides,
  };
  const bash = resolveTool('bash');
  if (bash === undefined) throw new Error('Expected bash on PATH');
  const child = spawn(bash, ['--noprofile', '--norc', '-eo', 'pipefail', scriptPath], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { status, stderr, stdout };
}

/** Serves the release's assets from the state in `releases`, taking each scripted reply before the default. */
function serveRelease(request: IncomingMessage, response: ServerResponse): void {
  const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  const match = /^\/v(?<version>[^/]+)\/shellcheck-v\k<version>\.linux\.x86_64\.tar\.(?<extension>gz|xz)$/.exec(
    pathname,
  );
  const extension = match?.groups?.['extension'];
  if (extension !== 'gz' && extension !== 'xz') {
    response.writeHead(404).end('Not Found');
    return;
  }
  releases.requests.push(extension);
  const reply = releases.replies[extension].shift();
  if (reply === 'reset') {
    request.socket.destroy();
    return;
  }
  if (reply !== undefined) {
    response.writeHead(reply).end('error');
    return;
  }
  const archive = fixture.archives[extension];
  if (!releases.available[extension] || archive === undefined) {
    response.writeHead(404).end('Not Found');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(archive);
}

/**
 * Writes `install` and `mkdir` shims that translate the step's GNU long options to the short forms, when the host's
 * tools reject them, as macOS's do, and returns their directory; returns an empty string when the host's tools are GNU.
 */
function writeGnuOptionShims(directory: string): string {
  if (spawnSync('install', ['--version']).status === 0) return '';
  mkdirSync(directory, { recursive: true });
  const shims: Record<string, string> = {
    install: '--mode=*) args+=(-m "${arg#--mode=}") ;;',
    mkdir: '--parents) args+=(-p) ;;',
  };
  for (const [tool, translation] of Object.entries(shims)) {
    const target = resolveTool(tool);
    if (target === undefined) throw new Error(`Expected ${tool} on PATH`);
    const shim = path.join(directory, tool);
    writeFileSync(
      shim,
      [
        '#!/bin/bash',
        'args=()',
        'for arg in "$@"; do',
        `  case "$arg" in ${translation} *) args+=("$arg") ;; esac`,
        'done',
        `exec ${target} "\${args[@]}"`,
        '',
      ].join('\n'),
    );
    chmodSync(shim, 0o755);
  }
  return directory;
}

// endregion | Helpers
