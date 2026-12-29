# rig-bridge: how it works

Mapped at 2026-12-29 from commit d43960b by Atlas 1.28.0.

## What this is

6 parts, mostly TypeScript (50 files), Astro (3), CSS (2) and JavaScript (1). Work enters through 5 doors; Deploy site to GitHub Pages, ci, Release and rig-bridge each reach 1 part, and Deploy site to GitHub Pages is followed because it comes first by name. It publishes to npm. It deploys a site to GitHub Pages. People run rig-bridge.

## What changed since 2026-12-05 (bd82628)

- ci's push trigger now also names `codecov.yml`.
- ci no longer runs src/cli-e2e.test.ts, src/cli.test.ts, src/commands/close.test.ts and 21 more.
- Deploy site to GitHub Pages now also starts on a pull request to main touching 2 paths.
- And 2 more changes to doors.
- package.json is now also read by src/site-a11y.test.ts.
- site/ is now read by CONTRIBUTING.md.
- site/src/components/MarkdownContent.astro is now read by src/site-a11y.test.ts.
- And 1 more new writer or reader of a place.
- 7 files added and 32 changed content, across 4 parts.

## What comes in

1. **Deploy site to GitHub Pages.** On a pull request to main touching 2 paths; on a push to main touching 2 paths; or by hand. Runs site/astro.config.mjs and site/src/.
2. **ci.** On a pull request; on a push touching 12 paths; or by hand. Runs src/cli.ts; builds src/.
3. **Release.** When a tag matching `v[0-9]+.[0-9]+.[0-9]+` or `v[0-9]+.[0-9]+.[0-9]+-*` is pushed; or by hand. Runs src/cli.ts, src/cli-e2e.test.ts, src/cli.test.ts and 24 more; builds src/.
4. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`7 9 * * 3`), Wednesday at 09:07 UTC; or by hand. Runs no file this map can see.
5. **rig-bridge** (a command people run). Runs src/cli.ts.

## What happens through Deploy site to GitHub Pages

1. The workflow runs site/astro.config.mjs and site/src/ in the site.
2. It deploys the site on a push to main or by hand.

## Who reads the results

Deploy site to GitHub Pages writes nothing this map can see.

## The other doors

**ci** runs src/cli.ts, builds src/, runs git, and uploads coverage to Codecov.

**Release** runs src/cli.ts, src/cli-e2e.test.ts, src/cli.test.ts and 24 more, builds src/, runs git, publishes to npm, and creates a GitHub release.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**rig-bridge** (a command people run) runs src/cli.ts and runs git.

## What breaks what

- **src** is imported by no other part and sits on the path of 3 doors.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since 0 source files reach 10 revisions; the floor rises to 10 when 25 do.

## What no test touches

Every code part is imported by at least one test.

## Written but never read

No place this map can see is written, so none goes unread.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

Nothing in this repository writes to a tracked place this map can see.

## Hand-authored

People write .github/, docs/, the repository root and site/. Nothing in this repository writes to them. The data in schemas/ is written by no code this map names.

## Where to start

.github/workflows/ci.yml → src/cli.ts → src/commands/init.ts → src/engine/config.ts → src/engine/rig-id.ts

Read those in order to follow one pull request end to end. This path follows ci, since Deploy site to GitHub Pages runs no file that leads on into code this map can follow.

Beside the path, src/cli.ts also calls src/commands/new.ts, src/commands/send.ts, src/commands/close.ts, src/commands/status.ts and 3 more files. Beside the path, src/commands/init.ts also calls src/engine/git.ts.

## What this map cannot see

- 9 writes and 44 reads go to a path their caller passes, not to this repository.
- 2 commands are built at run time and not followed.
- Statistics confidence is low: fewer than 25 source files reach 10 revisions in the window.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
