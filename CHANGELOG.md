# .github

Consumers pin each reusable workflow by its pointer tag (`@workflow/code-quality-pnpm-v8`), and each section here is named for one. A tag moves forward as non-breaking changes land, so a section grows after its tag is first cut; a breaking change opens the next tag instead. Entries marked 🚨 break consumers moving to that tag. The sections from `v7` down record the earlier repo-wide major tags.

## workflow/code-quality-pnpm-v8

### Features

- Versioned each reusable workflow with its own pointer tag, `workflow/{name}-v{major}`. Callers now pin `@workflow/code-quality-pnpm-v8`, which started at `v8`'s commit; the repo-wide `v8` tag is frozen and no longer receives changes. See [Moving from v8 to the pointer tag](README.md#moving-from-v8-to-the-pointer-tag).
- 🚨 Added actionlint to the `code-quality-pnpm` workflow, linting the caller's `.github/workflows` on every run; the `lint-workflows` input turns it off. See [Migrating from v7 to v8](README.md#migrating-from-v7-to-v8).
- Added a `node-floor-version` input to the `code-quality-pnpm` workflow, running every check job a second time on that Node version, such as a published package's `engines` floor, as a job named `<name> (Node <version>)`; the job on the pinned version keeps its name. See [Node version](README.md#node-version).
- Added a `check-commands` input to the `code-quality-pnpm` workflow, running each entry as its own job on its own runner. `check-command` is now optional and keeps its single `Code quality` job. See [Fanning checks out across runners](README.md#fanning-checks-out-across-runners).
- Added a readyup kit that checks a caller of the `code-quality-pnpm` workflow against the current major, run with `rdy run --from github:williamthorsen/.github`. See [Checking a caller](README.md#checking-a-caller).
- Added a `shellcheck-version` input to the `code-quality-pnpm` workflow, installing the named shellcheck release for the check command and for actionlint's shellcheck pass. See [Shell tools](README.md#shell-tools).
- Added runner selection to the `code-quality-pnpm` workflow, through a `CI_RUNS_ON` configuration variable or a `runs-on` input; the default stays `ubuntu-latest`. See [Runner](README.md#runner).
- Added a Prettier cache to the `code-quality-pnpm` workflow, so that `nmr fmt:check` rechecks only the files that changed since an earlier run; a restore prefers a cache saved earlier in the same workflow run. See [Prettier cache](README.md#prettier-cache).
- Limited the `code-quality-pnpm` workflow's pnpm store cache to GitHub-hosted runners, so that a self-hosted runner does not restore or save the store on every job. See [pnpm store cache](README.md#pnpm-store-cache).
- Replaced corepack with `pnpm/setup` in the `code-quality-pnpm` workflow, so that a runner without Node.js installs pnpm; the pnpm version still follows each consumer's `packageManager` field, which must name pnpm 11 or later.

### Bug fixes

- Fixed the `code-quality-pnpm` workflow's workflow-linting step failing with `gzip: stdin: not in gzip format` when GitHub answered the actionlint download with an error page: The step now retries a server error and, when the download still fails, reports curl's HTTP error. The step supports X64 and ARM64 runners, and a self-hosted runner reuses an actionlint binary of the pinned version from its tool cache.
- Fixed the `code-quality-pnpm` workflow's shellcheck install failing with `xz: Cannot exec` when the `.tar.gz` download failed for a transient reason on a runner without `xz`: The step now retries every transient download failure, falls back to the `.tar.xz` asset only when the release has no `.tar.gz`, and otherwise reports the download error. When a release before 0.11.0 needs `xz` and the runner lacks it, the error says so.
- Fixed the `code-quality-pnpm` workflow's Prettier cache restore taking the newest cache for the lockfile in place of one saved earlier in the same workflow run, when another run on the same ref saved a cache in between: The restore now tries the run's own caches first, then falls back to the newest cache for the lockfile, then for the OS.

### Documentation

- Documented that the `code-quality-pnpm` workflow runs `check-command`, `check-commands` entries, and `setup-command` as bash scripts, under which shell flags, and why event data must never be interpolated into them. See [Command inputs](README.md#command-inputs).

## workflow/delete-neon-preview-branch-v1

### Features

- Added the `delete-neon-preview-branch` workflow, which deletes the Neon branch `{prefix}{head ref}` that a preview integration created when its pull request closes. A missing branch is a success, and the workflow refuses the project's default or protected branch. See [`delete-neon-preview-branch-workflow.yaml`](README.md#delete-neon-preview-branch-workflowyaml).

## workflow/ci-failure-issue-v1

### Features

- Added the `ci-failure-issue` workflow, which keeps one open `ci-failure` issue in the calling repository when CI on its default branch fails, and comments on it when a later run fails or succeeds. The workflow never closes the issue, which closes through the pull request that fixes the cause. See [`ci-failure-issue-workflow.yaml`](README.md#ci-failure-issue-workflowyaml).

## v7

### Features

- Added a `shellspec-version` input to the `code-quality-pnpm` workflow, installing shellspec for the check command. Callers with a hand-rolled installer should see [Migrating from a hand-rolled shellspec install](README.md#migrating-from-a-hand-rolled-shellspec-install).
- 🚨 Made the caller's `.tool-versions` the default Node version source; `node-version` remains as an override. See [Migrating from v6 to v7](README.md#migrating-from-v6-to-v7).

### Removed

- 🚨 Removed the `sync-labels` workflow and its `labels.yaml` config. It declared `on: workflow_call`, so a caller pinned to it has no replacement and must drop the job.

### Dependencies

- Upgraded the pinned action versions and added dependabot to rotate them.

## v6

### Removed

- 🚨 Removed the built-in job-level `concurrency` group; concurrency is the caller's to declare. See [Migrating from v5 to v6](README.md#migrating-from-v5-to-v6).

## v5

### Features

- Added a `setup-command` input to the `code-quality-pnpm` workflow, for installing system dependencies before the checks run.
- Added an optional `bootstrap` step, run after dependency installation.
- Replaced `pnpm/action-setup` with corepack, so the pnpm version follows each consumer's `packageManager` field.

---

Releases below predate the tag-keyed scheme and were versioned as package semver, which nothing here publishes or consumes. The changesets that produced them were retired in `v7`.

## 1.2.0

### Features

- Made runtime versions optional and added fallbacks
- Added a schema for the `code-quality-pnpm` workflow

### Dependencies

- Added `@changesets/cli` to dev deps
