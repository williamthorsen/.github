# Agent guidance

## Releasing a reusable workflow

Callers pin each reusable workflow, a file under `.github/workflows/` that declares `on: workflow_call`, by its pointer tag, `workflow/{name}-v{major}`, so a change to one reaches them only when the tag includes it. Give every ticket that changes a reusable workflow two acceptance criteria: an entry in [CHANGELOG.md](CHANGELOG.md) under the workflow's section for the major that the change ships in, and its release, which moves that workflow's pointer tag or, for a breaking change, opens its next major. [Releasing](docs/releasing.md) describes the changelog check and both releases.

The release step runs after the pull request merges, and only on the developer's authorization, because it writes a tag that every caller reads. The developer runs it as `scripts/move-workflow-tag.sh <name>`. A tag left behind `main` fails the daily drift check that [Pointer drift check](docs/releasing.md#pointer-drift-check) describes.

Other changes do not need a tag move: Callers reach the readyup kit and the docs from `main`.
