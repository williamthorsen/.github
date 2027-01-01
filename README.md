<!-- readme-type: config -->

# .github

Organization-wide workflows and default templates.

## Reusable workflows

### Versioning

Each reusable workflow, `.github/workflows/{name}-workflow.yaml`, has its own pointer tag per major: `workflow/{name}-v{major}`. A caller pins the tag:

```yaml
uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
```

A pointer tag is mutable: It moves to the latest compatible commit as non-breaking changes land, so a caller receives them without changing its ref. A breaking change opens the next major's tag instead. Because each workflow has its own tag, a breaking change to one workflow leaves the callers of the others on their current major. [CHANGELOG.md](CHANGELOG.md) records each tag's changes, and [Releasing](docs/releasing.md) describes how a tag moves.

The repo-wide `v8` tag is frozen at its commit for existing callers and is never moved again; see [Moving from v8 to the pointer tag](#moving-from-v8-to-the-pointer-tag).

### `code-quality-pnpm-workflow.yaml`

Runs code quality and build checks for pnpm-based projects, on `ubuntu-latest` unless the caller names another runner (see [Runner](#runner)).

#### Inputs

| Name                 | Type      | Required | Default          | Description                                                                                                                                                                                                                                                                                                                                               |
| -------------------- | --------- | -------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check-command`      | `string`  | no       | `''`             | Command to run code quality and build checks in one job named `Code quality` (e.g., `pnpm run ci`, `nmr ci`). Runs as a bash script under `bash -e`; see [Command inputs](#command-inputs). Pass this or `check-commands`, not both.                                                                                                                      |
| `check-commands`     | `string`  | no       | `''`             | JSON array of `{ "name": ..., "command": ... }` entries, each run as its own job on its own runner. Each `command` runs as a bash script under `bash -e`; see [Command inputs](#command-inputs). Pass this or `check-command`, not both. See [Fanning checks out across runners](#fanning-checks-out-across-runners).                                     |
| `lint-workflows`     | `boolean` | no       | `true`           | Lint the repository's `.github/workflows` with actionlint. Set to `false` to skip the step. See [Workflow linting](#workflow-linting).                                                                                                                                                                                                                    |
| `node-floor-version` | `string`  | no       | `''`             | Node.js version on which to run every check job a second time, such as the `engines` floor of a published package. Omit to run each check once. See [Node version](#node-version).                                                                                                                                                                        |
| `node-version`       | `string`  | no       | `''`             | Explicit Node.js version. Overrides `node-version-file`. Omit to use the version your repository already declares.                                                                                                                                                                                                                                        |
| `node-version-file`  | `string`  | no       | `.tool-versions` | Path to a file declaring the Node.js version, relative to the repository root. Ignored when `node-version` is supplied.                                                                                                                                                                                                                                   |
| `runs-on`            | `string`  | no       | `''`             | Runner for every job: a JSON label, a JSON array of labels, a JSON runner-group object, or a bare label. Overrides the `CI_RUNS_ON` variable. Omit both to run on `ubuntu-latest`. See [Runner](#runner).                                                                                                                                                 |
| `setup-command`      | `string`  | no       | `''`             | Optional shell command to run after dependency installation and bootstrap, before the check command. Runs as a bash script under `bash -eo pipefail`; see [Command inputs](#command-inputs). Use for installing system dependencies. The consumer is responsible for sudo, package-manager flags, and any necessary index updates (e.g., apt-get update). |
| `shellcheck-version` | `string`  | no       | `''`             | Shellcheck release to install before the checks run (e.g., `0.11.0`). Omit to install nothing. The binary comes from the named release's own assets. See [Shell tools](#shell-tools).                                                                                                                                                                     |
| `shellspec-version`  | `string`  | no       | `''`             | Shellspec release to install before the checks run (e.g., `0.28.1`). Omit to install nothing. The installer comes from the named release's own tag.                                                                                                                                                                                                       |

#### Usage

Minimal caller:

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
```

The checks run on the Node version your repository's `.tool-versions` declares, so the caller names no version and there is nothing to keep in sync.

Install an apt package before running checks (e.g., `ripgrep`):

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
      setup-command: 'sudo apt-get update -qq && sudo apt-get install -y -qq ripgrep'
```

The `setup-command` runs after dependencies are installed and the optional `bootstrap` script, and before `check-command`. The workflow does not run `apt-get update` or supply `sudo` on the consumer's behalf — include those in the command when needed.

Lint shell scripts and run shell tests (e.g., `shellcheck` and `shellspec`):

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
      shellcheck-version: '0.11.0'
      shellspec-version: '0.28.1'
```

Run checks across a Node-version matrix:

```yaml
jobs:
  code-quality:
    strategy:
      fail-fast: false
      matrix:
        node-version: ['22.13.0', '24.18.0']
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      node-version: ${{ matrix.node-version }}
      check-command: 'pnpm run ci'
```

The workflow declares no concurrency of its own, so the matrix fans out with nothing beyond the matrix itself required. `fail-fast: false` is recommended for a compatibility matrix: without it, the first leg to fail cancels the others, so you would see only one failing Node version instead of every affected one.

Test a published package's `engines` floor beside the pinned Node version (see [Node version](#node-version)):

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
      node-floor-version: '24'
```

This runs two jobs, `code-quality / Code quality` on the version in `.tool-versions` and `code-quality / Code quality (Node 24)`.

Fan checks out across runners (see [Fanning checks out across runners](#fanning-checks-out-across-runners)):

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-commands: >-
        [
          { "name": "test", "command": "nmr test" },
          { "name": "lint", "command": "nmr lint" },
          { "name": "static", "command": "nmr typecheck && nmr fmt:check && pnpm run check:strict:post" }
        ]
```

#### Checking a caller

This repository publishes a [readyup](https://www.npmjs.com/package/readyup) kit that checks a caller against the workflow's current major: whether it pins that major's pointer tag, and whether it has made the changes that each major requires. Each failing check prints its fix, which links to a migration guide when one covers the change.

```shell
pnpm dlx readyup run --from github:williamthorsen/.github
```

A repository that already has readyup installed runs `rdy run --from github:williamthorsen/.github`.

The kit reads `.github/workflows/code-quality.yaml`, so a caller under another filename fails its first check. It runs from this repository's `main`, so it checks against the latest major. [Releasing](docs/releasing.md) describes how the kit follows each new major.

#### Fanning checks out across runners

`check-commands` runs each entry as its own job, on its own runner, so the checks run in parallel instead of one after another. The workflow builds the matrix, so the caller lists the legs and nothing more. The input is a JSON string because reusable-workflow inputs are scalars; it takes at least one entry, and each entry needs a non-empty `name` and `command`.

- Each leg is a separate check named after its entry (`code-quality / test`, `code-quality / lint`, ...), so branch protection names each leg instead of `Code quality`.
- `fail-fast` is off: a failing leg does not cancel the others, so one run reports every failing check.
- Every leg checks out, installs, bootstraps, and runs `setup-command` on its own. A leg whose command needs a build output includes the build in its command.
- A command that splits a composite script into legs no longer fires that script's nmr `:post` hook. Name the hook's step in the leg that replaces it, as the `static` leg above does with `pnpm run check:strict:post`.
- actionlint runs in one leg only, since every leg would lint the same files.
- An invalid or non-array `check-commands` fails with GitHub's own expression error before any leg starts.

With `check-command` instead, the workflow runs one job named `Code quality`, as it always has.

#### Command inputs

The workflow runs `check-command`, each `check-commands` entry's `command`, and `setup-command` as bash scripts. Each one takes the shell flags below:

| Input                                     | Shell               | A failure on the left of a pipe (`a \| b`)           |
| ----------------------------------------- | ------------------- | ---------------------------------------------------- |
| `check-command`, `check-commands` entries | `bash -e`           | passes unnoticed, unless the command sets `pipefail` |
| `setup-command`                           | `bash -eo pipefail` | fails the step                                       |

Because the value is executed as code, never interpolate event data, such as a pull-request title, a branch name, or a commit message, into it: `check-command: 'echo ${{ github.head_ref }}'` runs whatever the branch name contains. Read it at run time from the runner's default environment variables instead, such as `"$GITHUB_HEAD_REF"`, which the shell expands as data rather than as code.

#### Node version

By default the workflow reads the Node version from your repository's `.tool-versions`, the same file your local toolchain uses. Declaring the version once is the point: there is no second copy in the workflow call to drift from it, and no consistency test needed to catch the drift.

Precedence follows `actions/setup-node`: an explicit `node-version` wins over the file, which is what makes the compatibility matrix above work. Point `node-version-file` elsewhere to read a different file, such as `.nvmrc` or `package.json`.

A repository that publishes packages sets `node-floor-version` to the lowest Node that its packages' `engines` field accepts, so that CI tests that claim as well as the pinned version. Every check job, or every `check-commands` entry, then runs a second time on that version, as a job named `<name> (Node <version>)`. The job on the pinned version keeps its name, so existing branch protection still matches it; add the floor job's name to branch protection to make it required. A failure in either job fails the run, and actionlint runs in one job only. The value is a version such as `24`, `24.11`, or `24.11.1`; the workflow does not read it from `engines`, because `setup-node` resolves a range such as `>=24` to its newest match.

Three constraints on the file, each failing differently:

- It must exist. A repository with neither a `node-version` input nor the file fails with `The specified node version file at: ... does not exist`. Add `.tool-versions`, or pass `node-version` explicitly.
- It must declare a `nodejs` entry. A file present without one resolves to its own contents as the requested version, and the run fails with `Unable to find Node version '<contents>' for platform linux and architecture x64.` A polyglot `.tool-versions` kept for python or awscli alone lands here.
- The `nodejs` entry must carry a single version and no trailing whitespace. `nodejs 24.18.0` resolves; `nodejs 24.18.0 22.13.0` does not, and fails the same way as a missing entry. Entries for other tools on their own lines are ignored, so a multi-tool `.tool-versions` is fine.

#### Runner

Every job runs on `ubuntu-latest` unless the caller names another runner. To move a repository's checks without editing its caller workflow, set a `CI_RUNS_ON` configuration variable on the repository, or on the organization to cover every repository in it:

```shell
gh variable set CI_RUNS_ON --body '"self-hosted"'
```

To choose the runner for one caller workflow, pass the `runs-on` input, which overrides the variable:

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
      runs-on: '["self-hosted", "linux"]'
```

The variable and the input take the same forms:

- A JSON label: `"self-hosted"`
- A JSON array of labels, all of which the runner must have: `["self-hosted", "linux"]`
- A JSON runner-group object: `{"group": "ci", "labels": ["linux"]}`
- A bare label: `self-hosted`

A value that starts with `[`, `{`, or `"` is read as JSON, and any other value is read as one label. Invalid JSON fails with GitHub's own expression error before any job starts, and that error does not name the setting.

Other workflows that read `CI_RUNS_ON`, such as those in [node-monorepo-tools](https://github.com/williamthorsen/node-monorepo-tools), accept JSON only. Set the variable as JSON when those workflows share it, since a bare label fails there.

The runner applies to every job, including each `check-commands` leg. The workflow's steps assume a Linux runner that has `bash` and `curl`, plus `tar` and `gzip` when `lint-workflows` is on or `shellcheck-version` is set, and `xz` when it names a release before 0.11.0, which publishes only `.tar.xz` assets; the workflow installs pnpm and Node.js itself, so the runner needs neither.

#### Shell tools

`shellcheck` and `shellspec` check the shell code rather than being subjects of it, so the workflow provisions them the way it provisions Node and pnpm. When a caller sets `shellcheck-version` or `shellspec-version` to a release, the workflow puts the tool on `PATH` for the check command; when an input is unset, the workflow does not download anything for that tool. Both install under `$HOME/.local/bin`, without sudo.

`shellspec` is not in Ubuntu's apt repositories. `shellcheck` is, but a runner's copy follows its image rather than the calling repository: Ubuntu 24.04 ships 0.9.0, which reports findings that 0.11.0 does not, and a self-hosted runner may not have shellcheck at all. A pinned shellcheck replaces any copy that the runner already has, and the workflow-linting step's shellcheck pass uses it too, so one release checks both the workflows' `run:` scripts and the repository's own scripts.

Each input takes a concrete release, not a `latest` token. Every other version this workflow touches is pinned, and a floating one would let a tool's release change a caller's gate with no commit in either repository to explain it. Naming the release also fixes where the tool comes from: that release's own tag or assets, so no moving branch reaches the shell. `shellcheck-version` supports X64 and ARM64 runners, as does the workflow-linting step that `lint-workflows` enables.

Tools consumed by the code under test, such as `rg` or `jq`, are a different kind of dependency and stay in `setup-command`.

#### pnpm store cache

On a GitHub-hosted runner, the workflow restores the pnpm store before `pnpm install` and saves it at the end of the job. On a self-hosted runner, it does neither, so `pnpm install` uses whatever store the runner keeps between jobs. A self-hosted runner's round trip to GitHub's cache service can take longer than the checks themselves. `pnpm/setup` also caches its lockfile verification log on every runner, which is under a kilobyte.

#### Prettier cache

The workflow restores `node_modules/.cache/prettier/nmr-fmt/` before the check command and saves it afterward, so `nmr fmt:check` rechecks only the files that changed since an earlier run. It restores a cache saved earlier in the same workflow run if one exists, and otherwise the most recent cache for the runner's OS, preferring one from the same lockfile. It saves only when the checks changed the cache, including after a failed check.

The cache takes effect with an nmr that includes [williamthorsen/node-monorepo-tools#972](https://github.com/williamthorsen/node-monorepo-tools/issues/972); with an earlier nmr, or a check command that does not run `nmr-fmt`, nothing is saved. To run the check uncached, prefix the variable in the check command, as in `check-command: 'NMR_NO_CACHE=1 nmr ci'`; a caller's `env` does not reach a reusable workflow.

#### Workflow linting

After the check command, the workflow runs [actionlint](https://github.com/rhysd/actionlint) over the calling repository's `.github/workflows`, so a workflow that GitHub would reject fails the pull request rather than its first run after merge. A `${{ runner.temp }}` in a job-level `env:`, for example, is accepted by YAML but rejected by GitHub. The step runs even when the check command fails, so one run reports both results.

actionlint runs with its default checks, which include shellcheck on `run:` scripts. To configure them, such as declaring self-hosted runner labels or ignoring a finding by pattern, add a [`.github/actionlint.yaml`](https://github.com/rhysd/actionlint/blob/main/docs/config.md) to the calling repository, which actionlint reads from there. To skip the step entirely, set `lint-workflows: false`.

#### Concurrency

This workflow does not manage concurrency; that is the caller's responsibility. To cancel superseded runs (for example, when you push a new commit while checks from the previous one are still running), declare a **workflow-level** `concurrency` block in your caller — at the top of the workflow file, not inside the job that calls this workflow:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
```

Workflow-level concurrency cancels a superseded _run_ while leaving the current run's matrix legs intact, so it composes correctly with the matrix example above and with the legs of `check-commands`. A job-level group placed inside a matrixed caller would instead be shared across the legs and cancel them.

#### Migrating from v5 to v6

`v6` removes the built-in job-level `concurrency` group that earlier versions declared. If you relied on it to auto-cancel superseded runs, add the workflow-level `concurrency` block shown above to your caller. Callers that matrix over Node versions (or any other axis) no longer need a workaround — every leg now runs.

#### Migrating from v6 to v7

`v7` takes the Node version from your repository's `.tool-versions` instead of a version restated in the workflow call. Two steps:

1. Confirm `.tool-versions` exists and declares a `nodejs` entry. Both are required, and an absent file and a present file without the entry fail with different messages — see [Node version](#node-version) for both.
2. Delete the `node-version` input from your caller.

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@v7
    with:
      check-command: 'pnpm run ci'
      node-version: '24.18.0' # delete this line
```

Any test that guards against the two copies diverging (for example one built on `checkNodeVersionConsistency`) has nothing left to compare and can be deleted with it.

Keep `node-version` only where you mean to override the file, such as a compatibility matrix. It still takes precedence when supplied, so a matrixed caller needs no change beyond the tag.

#### Migrating from a hand-rolled shellspec install

Before this input existed, callers installed shellspec themselves through `setup-command`. Delete that entry and set `shellspec-version` instead:

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@v7
    with:
      check-command: 'pnpm run ci'
      shellspec-version: '0.28.1'
```

Delete it rather than leaving it alongside the input. The installer defaults to the same prefix this workflow installs into, and it aborts when its installation directory already exists, so a caller that sets both fails the run.

The input is additive, so `v7` carries it without a tag bump.

#### Migrating from v7 to v8

`v8` lints the caller's workflows with actionlint on every run, so a caller whose workflows already contain an error starts failing. Before moving the tag, run actionlint in the calling repository (`brew install actionlint`, then `actionlint` from the repository root) and fix what it reports, or configure the checks as described in [Workflow linting](#workflow-linting). To keep `v7` behavior instead, set `lint-workflows: false`:

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
    with:
      check-command: 'pnpm run ci'
      lint-workflows: false
```

#### Moving from v8 to the pointer tag

The repo-wide `v8` tag is frozen, so a caller pinned to it no longer receives fixes. `workflow/code-quality-pnpm-v8` started at the same commit, so the switch changes only the ref:

```yaml
jobs:
  code-quality:
    uses: williamthorsen/.github/.github/workflows/code-quality-pnpm-workflow.yaml@workflow/code-quality-pnpm-v8
```

### `delete-neon-preview-branch-workflow.yaml`

Deletes the Neon branch that a preview integration created for a pull request, once the pull request closes. The Vercel-managed Neon integration creates a branch `preview/<git branch>` for each preview deployment and deletes it only when Vercel's retention policy removes the branch's last deployment, weeks later; on Neon's free plan, which caps a project at 10 branches, those stale branches make new preview deployments fail.

#### Inputs

| Name            | Type     | Required | Default    | Description                                                                                                            |
| --------------- | -------- | -------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `branch-prefix` | `string` | no       | `preview/` | Prefix of the Neon branch; the branch's name is the prefix followed by the pull request's head ref. Must not be empty. |
| `project-id`    | `string` | yes      |            | ID of the Neon project that contains the preview branch.                                                               |
| `runs-on`       | `string` | no       | `''`       | Runner for the job, in the forms that [Runner](#runner) describes. Overrides the `CI_RUNS_ON` variable.                |

#### Secrets

| Name           | Required | Description                              |
| -------------- | -------- | ---------------------------------------- |
| `neon-api-key` | yes      | Neon API key with access to the project. |

#### Usage

Run the workflow when a pull request closes, merged or not:

```yaml
on:
  pull_request:
    types: [closed]

jobs:
  delete-neon-preview-branch:
    uses: williamthorsen/.github/.github/workflows/delete-neon-preview-branch-workflow.yaml@workflow/delete-neon-preview-branch-v1
    with:
      project-id: 'your-neon-project-id'
    secrets:
      neon-api-key: ${{ secrets.NEON_API_KEY }}
```

The workflow looks the branch up by its exact name and deletes it through Neon's API:

- A branch that does not exist is a success, so a pull request that never had a preview deployment passes.
- The workflow fails without deleting anything when the matched branch is the project's default or protected branch, when more than one branch has the name, or when the prefix or the head ref is empty.
- A pull request from a fork does not receive the caller's secrets, so the run fails on the missing key there.

#### Runner

The job runs on `ubuntu-latest` unless the `runs-on` input or the `CI_RUNS_ON` variable names another runner, as [Runner](#runner) describes for the code-quality workflow. The runner needs `bash`, `curl`, and `jq`.

### `ci-failure-issue-workflow.yaml`

Keeps one open issue labelled `ci-failure` in the calling repository, so that a failed CI run on the default branch reaches its owner. The workflow opens the issue when a watched run fails and comments on it when a later run fails or succeeds. It never closes the issue: The issue is the ticket for investigating the failure, so it closes through the pull request that fixes or improves the cause, or when a person closes it with the reason. A passing run does not close it, because a rerun that happens to pass does not resolve the cause.

The workflow takes no secrets: It uses the caller's `GITHUB_TOKEN`, with the permissions that the caller grants.

#### Inputs

| Name       | Type     | Required | Default | Description                                                                                                                                                                 |
| ---------- | -------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assignee` | `string` | no       | `''`    | Login to which a new issue is assigned. Omit to assign the repository's owner. An organization-owned repository passes a login, because an organization cannot be assigned. |
| `runs-on`  | `string` | no       | `''`    | Runner for the job, in the forms that [Runner](#runner) describes. Overrides the `CI_RUNS_ON` variable.                                                                     |

#### Usage

Call the workflow from a workflow of its own that runs when the CI workflow completes on the default branch:

```yaml
name: CI failure issue

on:
  workflow_run:
    workflows: [Code quality checks]
    types: [completed]
    branches: [main]

permissions:
  issues: write

jobs:
  ci-failure-issue:
    uses: williamthorsen/.github/.github/workflows/ci-failure-issue-workflow.yaml@workflow/ci-failure-issue-v1
```

- `workflows:` takes the `name:` of the CI workflow, not its filename. List several to watch each of them.
- GitHub runs a `workflow_run` workflow only from the file on the default branch, so the caller takes effect once it merges.
- The caller must grant `issues: write`. The workflow needs nothing else.

What the workflow records:

- A run whose conclusion is `failure`, `timed_out`, or `startup_failure` opens the issue, assigned and linking the run, when none is open, and otherwise comments on the open issue. Each entry states the conclusion.
- A run that succeeds comments on the open issue, which stays open, and does nothing when no issue is open.
- Any other conclusion, such as `cancelled`, records nothing.
- A run on any branch other than the default branch records nothing, whatever the caller's `branches:` filter says, and so does a run on a fork's branch of the same name.
- Several watched workflows share the one issue, and each entry names the workflow whose run it records.
- When more than one `ci-failure` issue is open, the workflow records on the oldest and warns.

The workflow creates the `ci-failure` label when the repository lacks it, with the colour `d93f0b` and the description `CI failed on the default branch; investigate and fix the cause`. A repository whose labels are synced from a declared set must declare the label with those values, or the sync reports it as undeclared.

Do not add a `concurrency` group to the caller. GitHub keeps at most one pending run per group and cancels the others, so a failure queued behind a later success would never open an issue. Without a group, two failures that finish together can open two issues, which the workflow tolerates.

#### Runner

The job runs on `ubuntu-latest` unless the `runs-on` input or the `CI_RUNS_ON` variable names another runner, as [Runner](#runner) describes for the code-quality workflow. The runner needs `bash`, `curl`, and `jq`.
