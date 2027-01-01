import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const WORKFLOW_PATH = path.join(import.meta.dirname, '..', '.github', 'workflows', 'ci-failure-issue-workflow.yaml');

const TOKEN = 'ghs-test-token-8d2e41';
const REPOSITORY = 'octo/app';
const RUN_URL = 'https://github.com/octo/app/actions/runs/42';

interface Issue {
  number: number;
  pull_request?: Record<string, unknown>;
}

interface RecordedRequest {
  authorization: string | undefined;
  body: unknown;
  method: string;
  url: URL;
}

/** The state that the mock GitHub API serves, reset before each test. */
const github: {
  assignable: boolean;
  hasLabel: boolean;
  labelCreateStatus: number;
  listStatus: number;
  openIssues: Issue[];
  requests: RecordedRequest[];
} = { assignable: true, hasLabel: true, labelCreateStatus: 201, listStatus: 200, openIssues: [], requests: [] };

const fixture: { apiUrl: string; script: string; server?: Server; workspace: string } = {
  apiUrl: '',
  script: '',
  workspace: '',
};

describe('ci-failure-issue-workflow.yaml', () => {
  beforeAll(async () => {
    fixture.script = readUpdateStepScript();
    const server = createServer((request, response) => void serveGitHub(request, response));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    fixture.server = server;
    fixture.apiUrl = `http://127.0.0.1:${getPort(server.address())}`;
  });

  beforeEach(() => {
    github.assignable = true;
    github.hasLabel = true;
    github.labelCreateStatus = 201;
    github.listStatus = 200;
    github.openIssues = [];
    github.requests = [];
    fixture.workspace = mkdtempSync(path.join(tmpdir(), 'ci-failure-issue-'));
  });

  afterEach(() => {
    rmSync(fixture.workspace, { force: true, recursive: true });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => fixture.server?.close(() => resolve()));
  });

  it('grants the job issues: write and nothing else', () => {
    const job = getRecord(getRecord(parseWorkflow(), 'jobs'), 'ci-failure-issue');

    expect(job['permissions']).toStrictEqual({ issues: 'write' });
  });

  it('when a run fails and no issue is open, opens one labelled issue linking the run and assigns it', async () => {
    const result = await runScript();

    expect(result.status).toBe(0);
    const created = findRequests('POST', `/repos/${REPOSITORY}/issues`);
    expect(created).toHaveLength(1);
    expect(created[0]?.body).toStrictEqual({
      body: expect.stringContaining(`CI run #7 failure on main at abcdef1: ${RUN_URL}`),
      labels: ['ci-failure'],
      title: 'CI fails on main',
    });
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues/101/assignees`)[0]?.body).toStrictEqual({
      assignees: ['octo'],
    });
    expect(github.requests.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('when a run times out, names the conclusion in the issue', async () => {
    const result = await runScript({ RUN_CONCLUSION: 'timed_out' });

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues`)[0]?.body).toMatchObject({
      body: expect.stringContaining('CI run #7 timed_out on main'),
    });
  });

  it('when a run fails and an issue is open, comments on it rather than opening another', async () => {
    github.openIssues = [{ number: 5 }];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues`)).toStrictEqual([]);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues/5/comments`)[0]?.body).toStrictEqual({
      body: `❌ CI run #7 failure at abcdef1: ${RUN_URL}`,
    });
  });

  it('when a run succeeds and an issue is open, comments on it and leaves it open', async () => {
    github.openIssues = [{ number: 5 }];

    const result = await runScript({ RUN_CONCLUSION: 'success' });

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues/5/comments`)[0]?.body).toStrictEqual({
      body: expect.stringMatching(
        new RegExp(`^✅ CI run #7 succeeded at abcdef1: ${RUN_URL}\n\nA passing run does not close`),
      ),
    });
    expect(listWrites().map((request) => request.url.pathname)).toStrictEqual([
      `/repos/${REPOSITORY}/issues/5/comments`,
    ]);
  });

  it('when a run succeeds and no issue is open, makes no write', async () => {
    const result = await runScript({ RUN_CONCLUSION: 'success' });

    expect(result.status).toBe(0);
    expect(listWrites()).toStrictEqual([]);
  });

  it('never sends a request that changes an issue itself', async () => {
    github.openIssues = [{ number: 5 }];
    await runScript({ RUN_CONCLUSION: 'success' });
    await runScript();
    github.openIssues = [];
    await runScript();

    expect(github.requests.filter((request) => request.method === 'PATCH')).toStrictEqual([]);
    expect(github.requests.some((request) => JSON.stringify(request.body ?? {}).includes('"state"'))).toBe(false);
  });

  it('when the label is missing, creates it before opening the issue', async () => {
    github.hasLabel = false;

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(listWrites().map((request) => request.url.pathname)).toStrictEqual([
      `/repos/${REPOSITORY}/labels`,
      `/repos/${REPOSITORY}/issues`,
      `/repos/${REPOSITORY}/issues/101/assignees`,
    ]);
    expect(listWrites()[0]?.body).toStrictEqual({
      color: 'd93f0b',
      description: 'CI failed on the default branch; investigate and fix the cause',
      name: 'ci-failure',
    });
  });

  it('when a concurrent run creates the label first, still opens the issue', async () => {
    github.hasLabel = false;
    github.labelCreateStatus = 422;

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues`)).toHaveLength(1);
  });

  it('when the label exists, does not create it', async () => {
    await runScript();

    expect(findRequests('POST', `/repos/${REPOSITORY}/labels`)).toStrictEqual([]);
  });

  it.each([
    { case: 'a branch other than the default branch', env: { RUN_HEAD_BRANCH: 'feature-x' } },
    { case: "a fork's branch named like the default branch", env: { RUN_HEAD_REPOSITORY: 'someone/app' } },
    { case: 'a cancelled run', env: { RUN_CONCLUSION: 'cancelled' } },
    { case: 'a skipped run', env: { RUN_CONCLUSION: 'skipped' } },
  ])('for $case, exits 0 without calling the API', async ({ env }) => {
    github.openIssues = [{ number: 5 }];

    const result = await runScript(env);

    expect(result.status).toBe(0);
    expect(github.requests).toStrictEqual([]);
  });

  it('if the owner cannot be assigned, still opens the issue and warns', async () => {
    github.assignable = false;

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues`)).toHaveLength(1);
    expect(result.stdout).toContain('::warning::Could not assign issue #101 to octo');
  });

  it('assigns the login that the assignee input names', async () => {
    await runScript({ ASSIGNEE: 'maintainer' });

    expect(findRequests('POST', `/repos/${REPOSITORY}/issues/101/assignees`)[0]?.body).toStrictEqual({
      assignees: ['maintainer'],
    });
  });

  it('when two issues are open, comments on the oldest and warns', async () => {
    github.openIssues = [{ number: 5 }, { number: 9 }];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(listWrites().map((request) => request.url.pathname)).toStrictEqual([
      `/repos/${REPOSITORY}/issues/5/comments`,
    ]);
    expect(result.stdout).toContain('::warning::More than one ci-failure issue is open (5 9)');
  });

  it('ignores a pull request that has the label', async () => {
    github.openIssues = [{ number: 3, pull_request: {} }];

    const result = await runScript();

    expect(result.status).toBe(0);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues/3/comments`)).toStrictEqual([]);
    expect(findRequests('POST', `/repos/${REPOSITORY}/issues`)).toHaveLength(1);
  });

  it('if called from an event other than workflow_run, exits 1 without calling the API', async () => {
    const result = await runScript({ EVENT_NAME: 'push' });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::');
    expect(github.requests).toStrictEqual([]);
  });

  it('if the API answers an unexpected status, exits 1 and names it', async () => {
    github.listStatus = 500;

    const result = await runScript();

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('::error::GitHub answered 500');
  });

  it('never prints the token, on success or on failure', async () => {
    const success = await runScript();
    github.listStatus = 500;
    const failure = await runScript();

    for (const result of [success, failure]) {
      expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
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

/** Returns the requests that the mock API received with a method and a path. */
function findRequests(method: string, pathname: string): RecordedRequest[] {
  return github.requests.filter((request) => request.method === method && request.url.pathname === pathname);
}

/** Returns the port on which a listening server accepts connections. */
function getPort(address: string | AddressInfo | null): number {
  if (address === null || typeof address === 'string') throw new TypeError('Expected a TCP address');
  return address.port;
}

/** Returns the mapping under a key of a parent mapping. */
function getRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  return assertRecord(parent[key], key);
}

/** Returns the requests that the mock API received with a method other than GET, in order. */
function listWrites(): RecordedRequest[] {
  return github.requests.filter((request) => request.method !== 'GET');
}

/** Parses the workflow file. */
function parseWorkflow(): Record<string, unknown> {
  return assertRecord(parse(readFileSync(WORKFLOW_PATH, 'utf8')), 'the workflow');
}

/** Reads a request's body and parses it as JSON, or returns undefined when it is empty. */
async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text === '' ? undefined : JSON.parse(text);
}

/** Returns the run script of the workflow's step whose id is `update`. */
function readUpdateStepScript(): string {
  const job = getRecord(getRecord(parseWorkflow(), 'jobs'), 'ci-failure-issue');
  const steps = job['steps'];
  if (!Array.isArray(steps)) throw new TypeError('Expected the job to have steps');
  const step = steps.map((entry) => assertRecord(entry, 'a step')).find((entry) => entry['id'] === 'update');
  const script = step?.['run'];
  if (typeof script !== 'string' || script.trim() === '') throw new Error('Expected the update step to have a script');
  return script;
}

/** Runs the step's script as GitHub runs a bash step, with the environment that the workflow sets for a failed run. */
async function runScript(overrides: Record<string, string> = {}) {
  const scriptPath = path.join(fixture.workspace, 'update.sh');
  writeFileSync(scriptPath, fixture.script);
  const env = {
    ASSIGNEE: 'octo',
    DEFAULT_BRANCH: 'main',
    EVENT_NAME: 'workflow_run',
    GITHUB_API_URL: fixture.apiUrl,
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_TOKEN: TOKEN,
    HOME: fixture.workspace,
    PATH: process.env['PATH'] ?? '',
    RUN_CONCLUSION: 'failure',
    RUN_HEAD_BRANCH: 'main',
    RUN_HEAD_REPOSITORY: REPOSITORY,
    RUN_HEAD_SHA: 'abcdef1234567890',
    RUN_NUMBER: '7',
    RUN_URL,
    RUN_WORKFLOW: 'CI',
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

/** Writes a JSON response. */
function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** Serves the issue, label, assignee, and comment endpoints that the script calls, from the state in `github`. */
async function serveGitHub(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const method = request.method ?? 'GET';
  const body = await readBody(request);
  github.requests.push({ authorization: request.headers.authorization, body, method, url });
  const repoPath = `/repos/${REPOSITORY}`;

  if (method === 'GET' && url.pathname === `${repoPath}/issues`) {
    if (github.listStatus !== 200) return sendJson(response, github.listStatus, { message: 'list failed' });
    return sendJson(response, 200, github.openIssues);
  }
  if (method === 'GET' && url.pathname === `${repoPath}/labels/ci-failure`) {
    return github.hasLabel
      ? sendJson(response, 200, { name: 'ci-failure' })
      : sendJson(response, 404, { message: 'Not Found' });
  }
  if (method === 'POST' && url.pathname === `${repoPath}/labels`) {
    return github.labelCreateStatus === 201
      ? sendJson(response, 201, body)
      : sendJson(response, 422, { errors: [{ code: 'already_exists', field: 'name', resource: 'Label' }] });
  }
  if (method === 'POST' && url.pathname === `${repoPath}/issues`) {
    return sendJson(response, 201, { number: 101 });
  }
  const assigneesMatch = /^\/repos\/octo\/app\/issues\/(\d+)\/assignees$/.exec(url.pathname);
  if (method === 'POST' && assigneesMatch) {
    const logins = github.assignable ? assertRecord(body, 'the body')['assignees'] : [];
    const assignees = Array.isArray(logins) ? logins.map((login) => ({ login })) : [];
    return sendJson(response, 201, { assignees, number: Number(assigneesMatch[1]) });
  }
  if (method === 'POST' && /^\/repos\/octo\/app\/issues\/\d+\/comments$/.test(url.pathname)) {
    return sendJson(response, 201, { id: 1 });
  }

  sendJson(response, 404, { message: 'Not Found' });
}

// endregion | Helpers
