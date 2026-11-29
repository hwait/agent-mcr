#!/usr/bin/env bash
# Refuses a release unless the GitHub environment that publishes it is
# protected (MCR-251, review 17714 P1). The release workflow runs it before
# anything is built, and again as the publish job's first step, because a
# re-run of that job alone skips the first check (review 17716 P3-2). GitHub
# creates an environment a job names when it does not exist, with no
# protection at all, so this check must pass first.
#
#   check-environment.sh <owner/repo> <environment>
#
# Passes only when the environment exists, has a required-reviewers rule with
# at least one reviewer, and may deploy from tags matching v* and nothing else.
# Every other answer, an API error included, refuses. It reads with `gh api`:
# in the workflow GH_TOKEN is the job's GITHUB_TOKEN, which needs `actions:
# read` ("Get an environment" and "List deployment branch policies" are under
# the Actions repository permission, read).
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 <owner/repo> <environment>" >&2
  exit 2
fi
repo=$1 name=$2
settings="https://github.com/$repo/settings/environments"

refuse() {
  echo "::error::Release refused: $1 Nothing was published. The owner sets this up under $settings (see the README's Releases section), then re-runs this workflow."
  exit 1
}

if ! environment=$(gh api "repos/$repo/environments/$name" 2>/dev/null); then
  refuse "the environment '$name' does not exist, or this job cannot read it (it needs actions: read)."
fi

if ! reviewers=$(jq '[.protection_rules[]? | select(.type == "required_reviewers") | .reviewers | length] | add // 0' <<<"$environment" 2>/dev/null); then
  refuse "GitHub's answer about the environment '$name' cannot be read."
fi
if ! [ "$reviewers" -ge 1 ] 2>/dev/null; then
  refuse "the environment '$name' has no required reviewer, so a release would not wait for the owner."
fi

if [ "$(jq -r '.deployment_branch_policy.custom_branch_policies // false' <<<"$environment")" != true ]; then
  refuse "the environment '$name' is not limited to chosen tags; it must accept tags matching v* only."
fi
if ! policies=$(gh api "repos/$repo/environments/$name/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type):\(.name)"] | sort | join(" ")' 2>/dev/null); then
  refuse "the deployment rules of '$name' cannot be read."
fi
if [ "$policies" != "tag:v*" ]; then
  refuse "the environment '$name' deploys from '${policies:-nothing}'; it must accept tags matching v* only."
fi

# `//` would turn false into the default as well: only a missing field counts as unknown
if [ "$(jq -r 'if .can_admins_bypass == null then true else .can_admins_bypass end' <<<"$environment")" = true ]; then
  echo "::notice::The environment '$name' lets administrators bypass its rules. A release still waits for a click; turning the bypass off makes that click a reviewer's approval."
fi
echo "The environment '$name' is protected: $reviewers required reviewer(s), tags v* only. Publishing waits for an approval there."
