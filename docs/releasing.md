# Releasing

Consumers pin each reusable workflow by its pointer tag, `workflow/{name}-v{major}` for `.github/workflows/{name}-workflow.yaml`, as the README's [Versioning](../README.md#versioning) section states. A non-breaking change moves the workflow's current tag forward; a breaking change opens its next major. [CHANGELOG.md](../CHANGELOG.md) records each tag's changes under a `## workflow/{name}-v{major}` section. The repo-wide `v<N>` tags are frozen and never move.

## Changelog entries

Every pull request that changes a reusable workflow, a file under `.github/workflows/` that declares `on: workflow_call`, also changes [CHANGELOG.md](../CHANGELOG.md), with an entry under that workflow's section for the major that the change ships in. The `Changelog` workflow runs `scripts/check-changelog.sh` against the pull request's diff and fails when the workflow changed without the changelog. Label the pull request `skip-changelog` when callers cannot observe the change, such as a comment-only edit; adding or removing the label re-runs the check.

## Moving a pointer tag

A non-breaking change reaches callers only when the workflow's pointer tag moves to include it. Once the change's pull request merges, run the script with the workflow's name from any branch or worktree of this repository:

```sh
scripts/move-workflow-tag.sh code-quality-pnpm
```

The script needs bash, git, and a signing key configured for git. It reads every input from `origin`: the workflow's current tag, the highest `## workflow/{name}-v{major}` section of [CHANGELOG.md](../CHANGELOG.md) at `origin/main` as the target major, and, for `code-quality-pnpm`, the readyup kit's `CODE_QUALITY_TARGET_MAJOR`. `scripts/move-workflow-tag.sh --help` and the script's header state what it refuses.

Before it changes any tag, the script lists the commits that touch the workflow since its current tag and asks for confirmation. Confirm only when every listed commit belongs in the current major and the changelog section lists the change. The script then creates a signed annotated tag at the head of `main`, pushes that tag object, and checks that `origin` now has it. A rerun after a move that succeeded reports that nothing moves.

Tag only merged commits on `main`, never a branch commit: Callers run whatever the tag names as soon as it moves.

## A new major

Opening the workflow's next `## workflow/{name}-v{major}` section in [CHANGELOG.md](../CHANGELOG.md) makes that major the script's target, so the script creates the new tag rather than moving the current one, and every commit that it lists belongs in the new major. The first major of a new workflow is created the same way, from its `-v1` section.

The readyup kit in `.readyup/kits/default.ts` checks callers of `code-quality-pnpm` against its current major, so a new major of that workflow changes the kit in the same pull request:

1. Raise `CODE_QUALITY_TARGET_MAJOR` to the new major, keeping the line's form, which the script parses, and point `CODE_QUALITY_TARGET_MIGRATION_URL` at the new major's migration guide in the README.
2. For each change that the new major requires of a caller and that a check of `code-quality.yaml` can detect, add a check gated with `skipUnlessWorkflowPinnedAtLeast(<new major>)`. Never move an existing check's floor: It records the major that introduced the requirement.
3. Recompile the kit with `pnpm exec rdy compile`, and commit the bundle and manifest with the source. CI fails when they do not reproduce from it.
4. Once the pull request merges, run `scripts/move-workflow-tag.sh code-quality-pnpm`, as [Moving a pointer tag](#moving-a-pointer-tag) describes.

`rdy run --from github:williamthorsen/.github` serves the kit from `main`, so callers see the new target as soon as the pull request merges.

## Pointer drift check

The `Workflow pointer drift` workflow runs `scripts/check-workflow-pointer-drift.ts` daily, and on dispatch. The run fails when a `workflow/{name}-v{major}` tag lacks a commit on `main` that touches its workflow, and its job summary lists the missing commits. After moving a tag, run the workflow by dispatch to confirm that the drift is cleared.

A tag kept behind `main` on purpose, such as an old major whose callers are migrating, takes a hold in `.config/workflow-pointer-holds.json`:

```json
[{ "tag": "workflow/code-quality-pnpm-v8", "through": "workflow/code-quality-pnpm-v9", "reason": "v9 supersedes v8" }]
```

The script is vendored from `williamthorsen/node-monorepo-tools`; its header names the source commit. That repository's `.github/workflows/README.md`, section "Pointer drift check", states how a hold applies.
