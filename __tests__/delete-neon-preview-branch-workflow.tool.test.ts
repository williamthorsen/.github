import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const WORKFLOW_PATH = path.join(
  import.meta.dirname,
  '..',
  '.github',
  'workflows',
  'delete-neon-preview-branch-workflow.yaml',
);

const API_KEY = 'neon-test-key-5f1c9a';
const PROJECT_ID = 'proj-123';

interface Branch {
  default?: boolean;
  id: string;
  name: string;
  primary?: boolean;
  protected?: boolean;
}

interface RecordedRequest {
  authorization: string | undefined;
  method: string;
  url: URL;
}

/** The state that the mock Neon API serves, reset before each test. */
const neon: {
  branches: Branch[];
  deleteStatuses: number[];
  listStatus: number;
  pageSize: number;
  requests: RecordedRequest[];
} = { branches: [], deleteStatuses: [], listStatus: 200, pageSize: 100, requests: [] };

const fixture: { apiUrl: string; script: string; server?: Server; workspace: string } = {
  apiUrl: '',
  script: '',
  workspace: '',
};

describe('delete-neon-preview-branch-workflow.yaml', () => {
  beforeAll(async () => {
    fixture.script = readDeleteStepScript();
    const server = createServer(serveNeon);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    fixture.server = server;
    fixture.apiUrl = `http://127.0.0.1:${getPort(server.address())}/api/v2`;
  });

  beforeEach(() => {
    neon.branches = [];
    neon.deleteStatuses = [];
    neon.listStatus = 200;
    neon.pageSize = 100;
    neon.requests = [];
    fixture.workspace = mkdtempSync(path.join(tmpdir(), 'delete-neon-preview-branch-'));
  });

  afterEach(() => {
    rmSync(fixture.workspace, { force: true, recursive: true });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => fixture.server?.close(() => resolve()));
  });

  it('declares the API key as a required secret and not as an input', () => {
    const workflowCall = getRecord(getRecord(parseWorkflow(), 'on'), 'workflow_call');

    expect(getRecord(getRecord(workflowCall, 'secrets'), 'neon-api-key')['required']).toBe(true);
    expect(Object.keys(getRecord(workflowCall, 'inputs'))).not.toContain('neon-api-key');
  });

  it('when the branch exists, deletes it and exits 0', async () => {
    neon.branches = [
      { id: 'br-preview', name: 'preview/feature-x' },
      { id: 'br-main', name: 'main', default: true },
    ];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(listDeletedIds()).toStrictEqual(['br-preview']);
    expect(neon.requests.every((request) => request.authorization === `Bearer ${API_KEY}`)).toBe(true);
  });

  it('if the branch does not exist, exits 0 without deleting, even when the search matches a longer name', async () => {
    neon.branches = [{ id: 'br-other', name: 'preview/feature-x-2' }];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(neon.requests.length).toBeGreaterThan(0);
    expect(listDeletedIds()).toStrictEqual([]);
  });

  it('when the branch is on a later page of the list, follows the cursor and deletes it', async () => {
    neon.pageSize = 1;
    neon.branches = [
      { id: 'br-other', name: 'preview/feature-x-2' },
      { id: 'br-preview', name: 'preview/feature-x' },
    ];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(listDeletedIds()).toStrictEqual(['br-preview']);
  });

  it.each([
    { case: 'the default branch', branch: { default: true } },
    { case: 'the primary branch', branch: { primary: true } },
    { case: 'a protected branch', branch: { protected: true } },
  ])('if the matched branch is $case, exits 1 without deleting', async ({ branch }) => {
    neon.branches = [{ id: 'br-preview', name: 'preview/feature-x', ...branch }];

    const result = await runScript();

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::');
    expect(listDeletedIds()).toStrictEqual([]);
  });

  it('if two branches have the exact name, exits 1 without deleting', async () => {
    neon.branches = [
      { id: 'br-a', name: 'preview/feature-x' },
      { id: 'br-b', name: 'preview/feature-x' },
    ];

    const result = await runScript();

    expect(result.status).toBe(1);
    expect(listDeletedIds()).toStrictEqual([]);
  });

  it.each([
    { case: 'the head ref is empty', env: { GITHUB_HEAD_REF: '' } },
    { case: 'the prefix is empty', env: { BRANCH_PREFIX: '' } },
    { case: 'the API key is empty', env: { NEON_API_KEY: '' } },
    { case: 'the project ID is empty', env: { NEON_PROJECT_ID: '' } },
  ])('if $case, exits 1 without calling the API', async ({ env }) => {
    neon.branches = [{ id: 'br-main', name: 'main', default: true }];

    const result = await runScript(env);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::');
    expect(neon.requests).toStrictEqual([]);
  });

  it('when the deletion answers 423 and then 200, retries and exits 0', async () => {
    neon.branches = [{ id: 'br-preview', name: 'preview/feature-x' }];
    neon.deleteStatuses = [423, 200];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(listDeletedIds()).toStrictEqual(['br-preview', 'br-preview']);
  });

  it('when the deletion answers 404, exits 0', async () => {
    neon.branches = [{ id: 'br-preview', name: 'preview/feature-x' }];
    neon.deleteStatuses = [404];

    expect((await runScript()).status).toBe(0);
  });

  it.each([
    { case: 'the list', setUp: () => (neon.listStatus = 500) },
    { case: 'the deletion', setUp: () => (neon.deleteStatuses = [500]) },
  ])('if $case answers an unexpected status, exits 1', async ({ setUp }) => {
    neon.branches = [{ id: 'br-preview', name: 'preview/feature-x' }];
    setUp();

    const result = await runScript();

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('500');
  });

  it('never prints the API key, on success or on failure', async () => {
    neon.branches = [{ id: 'br-preview', name: 'preview/feature-x' }];
    const success = await runScript();
    neon.listStatus = 500;
    const failure = await runScript();

    for (const result of [success, failure]) {
      expect(`${result.stdout}${result.stderr}`).not.toContain(API_KEY);
    }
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

/** Returns the mapping under a key of a parent mapping. */
function getRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  return assertRecord(parent[key], key);
}

/** Returns the port on which a listening server accepts connections. */
function getPort(address: string | AddressInfo | null): number {
  if (address === null || typeof address === 'string') throw new TypeError('Expected a TCP address');
  return address.port;
}

/** Returns the IDs that the mock API received DELETE requests for, in order. */
function listDeletedIds(): string[] {
  return neon.requests
    .filter((request) => request.method === 'DELETE')
    .map((request) => request.url.pathname.split('/').at(-1) ?? '');
}

/** Parses the workflow file. */
function parseWorkflow(): Record<string, unknown> {
  return assertRecord(parse(readFileSync(WORKFLOW_PATH, 'utf8')), 'the workflow');
}

/** Returns the run script of the workflow's step whose id is `delete`. */
function readDeleteStepScript(): string {
  const job = getRecord(getRecord(parseWorkflow(), 'jobs'), 'delete-neon-preview-branch');
  const steps = job['steps'];
  if (!Array.isArray(steps)) throw new TypeError('Expected the job to have steps');
  const step = steps.map((entry) => assertRecord(entry, 'a step')).find((entry) => entry['id'] === 'delete');
  const script = step?.['run'];
  if (typeof script !== 'string' || script.trim() === '') throw new Error('Expected the delete step to have a script');
  return script;
}

/** Runs the step's script as GitHub runs a bash step, with the environment that the workflow sets. */
async function runScript(overrides: Record<string, string> = {}) {
  const scriptPath = path.join(fixture.workspace, 'delete.sh');
  writeFileSync(scriptPath, fixture.script);
  const env = {
    BRANCH_PREFIX: 'preview/',
    GITHUB_HEAD_REF: 'feature-x',
    HOME: fixture.workspace,
    NEON_API_KEY: API_KEY,
    NEON_API_URL: fixture.apiUrl,
    NEON_PROJECT_ID: PROJECT_ID,
    NEON_RETRY_ATTEMPTS: '3',
    NEON_RETRY_DELAY_SECONDS: '0',
    PATH: process.env['PATH'] ?? '',
    RUNNER_TEMP: fixture.workspace,
    ...overrides,
  };
  const child = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', scriptPath], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { status, stderr, stdout };
}

/** Serves the two Neon endpoints that the script calls, from the state in `neon`. */
function serveNeon(request: IncomingMessage, response: ServerResponse): void {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const method = request.method ?? 'GET';
  neon.requests.push({ authorization: request.headers.authorization, method, url });
  const branchesPath = `/api/v2/projects/${PROJECT_ID}/branches`;

  if (method === 'GET' && url.pathname === branchesPath) {
    if (neon.listStatus !== 200) return sendJson(response, neon.listStatus, { message: 'list failed' });
    const search = url.searchParams.get('search') ?? '';
    const found = neon.branches.filter((branch) => branch.name.includes(search));
    const start = Number(url.searchParams.get('cursor') ?? '0');
    const end = start + neon.pageSize;
    return sendJson(response, 200, {
      branches: found.slice(start, end),
      pagination: end < found.length ? { next: String(end) } : {},
    });
  }

  if (method === 'DELETE' && url.pathname.startsWith(`${branchesPath}/`)) {
    const status = neon.deleteStatuses.shift() ?? 200;
    return sendJson(response, status, status === 200 ? { branch: {}, operations: [] } : { message: 'delete failed' });
  }

  sendJson(response, 404, { message: 'not found' });
}

/** Writes a JSON response. */
function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

// endregion | Helpers
