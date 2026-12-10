#!/usr/bin/env bash
set -euo pipefail

# move-workflow-tag.sh: Moves a reusable workflow's pointer tag to the head of main, or creates its next major.
#
# A reusable workflow .github/workflows/<name>-workflow.yaml is published by the pointer tag workflow/<name>-v<N>. The
# script reads every input from origin rather than from the working tree, so it runs from any branch or worktree. The
# current major is the highest workflow/<name>-v<N> tag on origin; the target major is the highest heading
# '## workflow/<name>-v<N>' in CHANGELOG.md at origin/main. Equal, the script moves the tag; one higher, or 1 when the
# workflow does not have a tag yet, it creates the target tag; anything else, it refuses. For code-quality-pnpm, the
# readyup kit's CODE_QUALITY_TARGET_MAJOR at origin/main must also equal the target. The script refuses when main does
# not descend from the current tag, and it never writes a bare v<N> tag.
#
# After confirmation, it creates a signed annotated tag at origin/main and pushes that tag object by its ID, leased
# against the remote value read before the prompt, then verifies that origin's tag is that object and peels to
# origin/main. A local rewrite of the tag or a concurrent remote move therefore fails the run instead of passing it.
#
# Usage:
#   move-workflow-tag.sh <name>
#   move-workflow-tag.sh --help

PROG="$(basename "$0")"
readonly PROG
readonly REMOTE=origin
readonly CHANGELOG_PATH=CHANGELOG.md
readonly KIT_PATH=.readyup/kits/default.ts
readonly KIT_WORKFLOW=code-quality-pnpm
readonly WORKFLOWS_DIR=.github/workflows

# Main flow
main() {
  # Validate arguments
  if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    show_usage 0
  fi
  if [[ $# -ne 1 ]]; then
    echo "$PROG: Expected 1 argument, got $#" >&2
    show_usage
  fi
  local name="$1"
  if [[ ! "$name" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "$PROG: Invalid workflow name '$name'; expected lowercase letters, digits, and hyphens" >&2
    show_usage
  fi
  local workflow_path="$WORKFLOWS_DIR/$name-workflow.yaml"
  local tag_prefix="workflow/$name-v"

  # Check dependencies
  if ! command -v git &>/dev/null; then
    echo "$PROG: Required command 'git' not found" >&2
    exit 127
  fi

  # Fetch main and the tags
  git fetch --quiet --force --tags "$REMOTE" "+refs/heads/main:refs/remotes/$REMOTE/main" ||
    die "Could not fetch main and the tags from $REMOTE"
  local main_id
  main_id=$(git rev-parse --verify --quiet "refs/remotes/$REMOTE/main^{commit}") ||
    die "Could not resolve $REMOTE/main after the fetch"

  # Check the workflow
  local workflow_source
  workflow_source=$(git show "$main_id:$workflow_path" 2>/dev/null) ||
    die "$workflow_path does not exist at $REMOTE/main"
  declares_workflow_call "$workflow_source" ||
    die "$workflow_path at $REMOTE/main does not declare the workflow_call trigger"

  # Read the remote's pointer tags before the prompt, so that the lease covers a remote move during it
  local remote_tags current
  remote_tags=$(git ls-remote --tags "$REMOTE") || die "Could not list the tags on $REMOTE"
  current=$(list_majors "$remote_tags" "$tag_prefix" | sort --numeric-sort | tail -n 1)
  [[ -n "$current" ]] && current=$((10#$current))

  # Read the changelog's target major
  local changelog target
  changelog=$(git show "$main_id:$CHANGELOG_PATH") || die "Could not read $CHANGELOG_PATH at $REMOTE/main"
  target=$(list_changelog_majors "$changelog" "$tag_prefix" | sort --numeric-sort | tail -n 1)
  [[ -n "$target" ]] || die "$CHANGELOG_PATH at $REMOTE/main lacks a '## $tag_prefix<N>' section"
  target=$((10#$target))

  # Check the kit's target major
  if [[ "$name" == "$KIT_WORKFLOW" ]]; then
    local kit_source kit_target
    kit_source=$(git show "$main_id:$KIT_PATH") || die "Could not read $KIT_PATH at $REMOTE/main"
    kit_target=$(sed -n 's/^const CODE_QUALITY_TARGET_MAJOR = \([0-9][0-9]*\);$/\1/p' <<<"$kit_source")
    [[ -n "$kit_target" ]] || die "Could not read CODE_QUALITY_TARGET_MAJOR from $KIT_PATH at $REMOTE/main"
    ((10#$kit_target == target)) ||
      die "The kit targets v$((10#$kit_target)), but $CHANGELOG_PATH targets $tag_prefix$target"
  fi

  # Decide the mode
  local mode tag_name base_id="" lease_id=""
  if [[ -z "$current" ]]; then
    ((target == 1)) ||
      die "$CHANGELOG_PATH targets $tag_prefix$target, but $REMOTE does not have a $tag_prefix<N> tag;" \
        "expected ${tag_prefix}1"
    mode=create
  elif ((target == current)); then
    mode=move
  elif ((target == current + 1)); then
    mode=create
  else
    die "$CHANGELOG_PATH targets $tag_prefix$target, but the current major on $REMOTE is $tag_prefix$current;" \
      "expected $tag_prefix$current or $tag_prefix$((current + 1))"
  fi
  tag_name="$tag_prefix$target"

  if [[ -n "$current" ]]; then
    base_id=$(peel_remote_tag "$remote_tags" "$tag_prefix$current")
    if [[ "$mode" == move ]]; then
      lease_id=$(find_remote_ref "$remote_tags" "refs/tags/$tag_name")
      if [[ "$base_id" == "$main_id" ]]; then
        echo "$tag_name already points to $(git rev-parse --short "$main_id") on $REMOTE; nothing to move."
        exit 0
      fi
    fi
    git merge-base --is-ancestor "$base_id" "$main_id" ||
      die "$REMOTE/main does not descend from $tag_prefix$current ($base_id); refusing to tag off its history"
  fi

  # List the commits and confirm
  local -a range=("$main_id")
  local since=""
  if [[ -n "$base_id" ]]; then
    range=("$base_id..$main_id")
    since=" since $tag_prefix$current"
  fi
  local total touching
  total=$(git rev-list --count "${range[@]}")
  touching=$(git rev-list --count "${range[@]}" -- "$workflow_path")
  echo "Commits on $REMOTE/main$since that touch $workflow_path:"
  git log --oneline "${range[@]}" -- "$workflow_path"
  echo "The move also includes $((total - touching)) commits that do not touch it."
  echo
  local main_short base_short=""
  main_short=$(git rev-parse --short "$main_id")
  [[ -n "$base_id" ]] && base_short=$(git rev-parse --short "$base_id")
  echo "Confirm only if every commit above belongs in $tag_name and $CHANGELOG_PATH lists it."
  if [[ "$mode" == move ]]; then
    printf 'Move %s from %s to %s, locally and on %s? [y/N] ' "$tag_name" "$base_short" "$main_short" "$REMOTE"
  else
    printf 'Create %s at %s, locally and on %s? [y/N] ' "$tag_name" "$main_short" "$REMOTE"
  fi
  local answer
  read -r answer || answer=""
  if [[ "$answer" != y && "$answer" != yes ]]; then
    die "Declined; no tag changed"
  fi

  # Create the signed tag and pin its object; the summary at the end replaces git's own report of the update
  local -a force=()
  [[ "$mode" == move ]] && force=(--force)
  git tag ${force[@]+"${force[@]}"} --sign --message "$tag_name" "$tag_name" "$main_id" >/dev/null ||
    die "Could not create the signed tag $tag_name"
  local tag_id
  tag_id=$(git rev-parse --verify --quiet "refs/tags/$tag_name") || die "Could not resolve the new tag $tag_name"
  if [[ "$(git cat-file -t "$tag_id")" != tag || "$(git rev-parse "$tag_id^{commit}")" != "$main_id" ]]; then
    die "The local $tag_name changed after its creation and no longer names a tag at $main_id; nothing was pushed, so rerun"
  fi

  # Push the tag object by its ID
  if [[ "$mode" == move ]]; then
    git push --quiet --force-with-lease="refs/tags/$tag_name:$lease_id" "$REMOTE" "$tag_id:refs/tags/$tag_name" ||
      die "Could not push $tag_name; $REMOTE may have moved it since the fetch"
  else
    git push --quiet "$REMOTE" "$tag_id:refs/tags/$tag_name" ||
      die "Could not push $tag_name; $REMOTE may have created it since the fetch"
  fi

  # Verify the remote
  local pushed_tags pushed_id pushed_peel
  pushed_tags=$(git ls-remote --tags "$REMOTE") || die "Could not list the tags on $REMOTE to verify the push"
  pushed_id=$(find_remote_ref "$pushed_tags" "refs/tags/$tag_name")
  pushed_peel=$(peel_remote_tag "$pushed_tags" "$tag_name")
  if [[ "$pushed_id" != "$tag_id" || "$pushed_peel" != "$main_id" ]]; then
    echo "$PROG: $REMOTE's $tag_name is $pushed_id, peeling to $pushed_peel;" \
      "expected $tag_id, peeling to $main_id" >&2
    exit 1
  fi
  if [[ "$mode" == move ]]; then
    echo "$tag_name now points to $main_short, locally and on $REMOTE (was $base_short)."
  else
    echo "$tag_name now points to $main_short, locally and on $REMOTE."
  fi
}

# region | Helper functions

# Succeeds when the workflow source declares the workflow_call trigger.
declares_workflow_call() {
  grep --quiet --extended-regexp \
    '^on:.*\bworkflow_call\b|^[[:space:]]+(-[[:space:]]*)?workflow_call[[:space:]]*(:|$)' <<<"$1"
}

# Prints an error message and exits with status 1.
die() {
  echo "$PROG: $*" >&2
  exit 1
}

# Prints the object ID of a ref in `git ls-remote` output, or nothing when the ref is absent.
find_remote_ref() {
  awk -v ref="$2" '$2 == ref { print $1 }' <<<"$1"
}

# Prints the major number of each '## <prefix><N>' heading in the changelog.
list_changelog_majors() {
  awk -v heading="## $2" 'index($0, heading) == 1 && substr($0, length(heading) + 1) ~ /^[0-9]+$/ {
    print substr($0, length(heading) + 1)
  }' <<<"$1"
}

# Prints the major number of each <prefix><N> tag in `git ls-remote` output.
list_majors() {
  awk -v ref="refs/tags/$2" 'index($2, ref) == 1 && substr($2, length(ref) + 1) ~ /^[0-9]+$/ {
    print substr($2, length(ref) + 1)
  }' <<<"$1"
}

# Prints the commit that a tag in `git ls-remote` output names, which is the ref itself for a lightweight tag.
peel_remote_tag() {
  local peeled
  peeled=$(find_remote_ref "$1" "refs/tags/$2^{}")
  if [[ -n "$peeled" ]]; then
    echo "$peeled"
  else
    find_remote_ref "$1" "refs/tags/$2"
  fi
}

# Displays command-line syntax: to stdout for a help request (exit 0), to stderr otherwise.
show_usage() {
  local code="${1:-2}" fd=2
  ((code == 0)) && fd=1
  cat >&"$fd" <<USAGE
Moves a reusable workflow's pointer tag, workflow/<name>-v<N>, to the head of main, or creates the next major when
the workflow's newest section in $CHANGELOG_PATH names it.

Usage:
  $PROG <name>
  $PROG --help

Arguments:
  name         The workflow's name: $WORKFLOWS_DIR/<name>-workflow.yaml, such as $KIT_WORKFLOW

Options:
  -h, --help   Show this help

The script fetches from origin, lists the commits that the tag would publish, and asks for confirmation on stdin
before it changes any tag. It signs the tag with the key configured for git. It never writes a bare v<N> tag.

Dependencies:
  git          Fetches, signs, pushes, and verifies the tag
USAGE
  exit "$code"
}
# endregion | Helper functions

main "$@"
