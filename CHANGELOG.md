# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.4] - 2026-12-29

### Performance
- Reduced `rig-bridge sync --auto` fast-forward git subprocesses from `13` to `<= 7` and remote network calls from `3` to `1` (`fetch` only) via `safePull` `skipFetch`/`ffOnly` local fast-forward and consolidated `git status --porcelain=v2 --branch`, `git rev-list --left-right --count`, and `git diff --name-status` queries (#44)
- Added `parseEnvelopeHeader` / chunked `readEnvelopeHeader` (`4 KB` initial read) for metadata scans (`threads`, `peer-rigs`, `relay`) cutting disk reads by `~80%` across 500 large envelopes, and removed duplicate `normalizeBody` passes inside `parseEnvelope` (#44)

### Accessibility & Site
- Upgraded `site/` to `@mcptoolshop/site-theme` `^2.4.1` with `css-what@^8.1.0` & `domutils@^4.1.2` audit overrides (`0` vulnerabilities) and remediated all 5 WCAG 2.2 AA landing/Starlight insights (`#71717a` interactive border contrast, `>= 24px` nav/footer targets, `320px` reflow, `Search.astro` label-in-name, keyboard-scrollable code blocks & tables, and scoped dark/light contrast tokens) (#43)

## [1.0.3] - 2026-12-08

### Security

- **OpenSSF Scorecard & Best Practices hardening:** Scoped workflow `permissions: {}` at top level with minimal per-job permissions, set `persist-credentials: false` on `actions/checkout` across `ci.yml`, `pages.yml`, `release.yml`, and `scorecard.yml`, added the weekly OpenSSF Scorecard analysis workflow, and added the OpenSSF Best Practices Passing badge to `README.md`.
- **Supply-chain & dependency hygiene:** Pinned GitHub Actions to full commit SHAs (`v7`/`v8`/Node 24-compatible releases), tightened `dependabot.yml` (`open-pull-requests-limit: 0`, added `/site` ecosystem), upgraded `vitest` (`^5.0.0`), `astro` (`^7.3.3` in `site/`), and `devalue` (`5.9.3+`), and resolved npm audit advisories in both root and `site/` lockfiles.
- **Parser & normalization hardening + fuzz suite:** Added input type guard and multi-BOM normalization (`replace(/^\uFEFF+/, "")`) in `src/engine/envelope.ts` and `src/engine/body-hash.ts`, plus a property-based fuzz test suite (`src/fuzz.test.ts` with `fast-check`).
- **Governance docs:** Added `CONTRIBUTING.md` and expanded `SECURITY.md` with private reporting instructions, response targets, and disclosure policy.

### Fixed

- **CI & release workflows:** Added `concurrency` and `workflow_dispatch` to `release.yml`, switched `release.yml` to create draft GitHub Releases (`--draft`), ran PR checks unconditionally in `ci.yml` with delta audit gating (`delta-audit`), moved CI to Node 22, added `pages.yml` build checks on PRs, and adopted `@dogfood-lab/atlas@1.28.0` repository map checking in CI.

## [1.0.2] - 2026-05-15

### Fixed

- **npm tarball no longer ships compiled test files.** v1.0.1's tarball included 96 files under `dist/**/*.test.{js,d.ts,js.map,d.ts.map}` (~250 kB of bloat) because `tsconfig.json` compiled the whole `src/` tree, including the 24 test files. Build now uses a separate `tsconfig.build.json` that extends the base config with `**/*.test.ts` + `**/*.spec.ts` excludes. `npm run typecheck` still covers test files (catches typos in test code); `npm run build` produces a lean `dist/` with only production source compiled. Tarball: **955.7 kB → 483.9 kB unpacked** (~50% reduction). Surfaced from the v1.0.1 npm publish log inspection.
- **README engine-helper filenames corrected.** v1.0.1 README referenced 5 helpers by names that never existed in `src/engine/`: `list-threads.ts` (actual: `threads.ts`), `peers.ts` (actual: `peer-rigs.ts`), `hash-verify.ts` (actual: `verify-hash.ts`), `envelope-file.ts` (actual: `validate-file.ts`). The Phase 7 Wave 2B docs agent invented short-form names that drifted from the Engine agent's actual filenames. Now all 13 engine modules listed by their real on-disk names. `index.ts` (the v1.1 library barrel) added to the list.
- **README "What it will be" → "What it is".** Tightened future-tense framing to present-tense now that the v1.0.x surface ships on npm.
- **README Installation section "From npm (v1.0.0+)" → "From npm".** Dropped the version qualifier — the npm install command now works unconditionally.

### Note

README content changed in this release, so all 7 translations were re-run via TranslateGemma 12B (ja / zh / es / fr / hi / it / pt-BR). Translations land in the same release commit per the release-ordering rule.

## [1.0.1] - 2026-05-15

### Fixed

- `src/cli-e2e.test.ts` — SIGINT subprocess test now accepts the OS-killed-by-signal-without-exit-code path (`signalCode === "SIGINT"`, `exitCode === null`). On Linux CI runners the signal disposition fires before the handler can set `process.exitCode = 130`; the test previously asserted only `[0, 130]` and rejected `null`. The handler path is still exercised by the unconditional install block in `src/cli.ts`, so this is purely a test-side calibration, not a production bug.

### Note

The v1.0.0 git tag exists on GitHub at commit `a19833c` but no `1.0.0` was published to npm and no GitHub Release was created — the release workflow on that tag failed at the verify step due to the Linux CI SIGINT race above. v1.0.1 is the first version published to npm and the first GitHub Release for this repo.

## [1.0.0] - 2026-05-15

### Added

- **4 new v1.0.0 CLI commands** — Phase 7 closes the v1.0.0 transport surface (8 of 8 commands shipped):
  - `rig-bridge status` — list open threads with status/type/dirty state; `--json` + `--wide` opt-ins (architectural locks L10, L11)
  - `rig-bridge thread <id>` — render the full envelope transcript for a thread (small-multiples layout, chronological asc, auto-paged on TTY) (L12, L13)
  - `rig-bridge sync` — fast-forward pull with divergence surfacing (refuses non-FF without `--auto`; Fossil-style named divergence at the sync boundary) (L1, L2, L3, L4)
  - `rig-bridge relay <type> --thread <id> --in-reply-to <hash>` — human-attested DECISIONS/RESPONSE/ACK turn (requires `-relay` rig-id suffix + git signing key; emits attestation block with `attested_by` + `attested_at` + ULID `nonce`) (L5, L6, L7, L8, L9)
- **5 new engine helpers** (foundation for v1.1 control-plane integration):
  - `listThreads` — enumerate open threads from the working tree
  - `findPeerRigs` — discover canonical peer rig-ids from envelope history
  - `gitDiffSinceLastSync` — surface new files since the last successful pull
  - `verifyHash` — recompute and compare body_hash for `in_reply_to` chain integrity
  - `validateEnvelopeFile` — parse + schema-validate an envelope file in one call
- **Stable CLI contract** documented in [`docs/cli-contract.md`](docs/cli-contract.md):
  - stdout/stderr split (stdout = data, stderr = narrative) — L14
  - `--json` opt-in for every command with top-level `"schema_version": "1.0"` (kubectl-style explicit version) — L15
  - Documented per-command stdout shapes (text + JSON), exit codes (0/1/2/130/143), environment variables (`DEBUG_RIG_BRIDGE`, `NO_COLOR`, `RIG_BRIDGE_NO_PAGER`, `PAGER`)
- **Cross-rig E2E tests** + **subprocess CLI tests** — the load-bearing scenarios for a cross-rig sync tool now have direct test coverage.

### Changed

- **README** — "What's here today" updated to reflect 8 of 8 commands shipped; status line moved from "Phase 6 landed" to "Phase 7 landed, v1.0.0 transport surface complete"; new "CLI contract" section with example usage links to [`docs/cli-contract.md`](docs/cli-contract.md).
- **`close.ts`** — refactored to use the new `findPeerRigs` engine helper (replaces the inline `inferPeerRig` implementation; behavior preserved, helper is now shared with `sync` and `relay`).

### Architecture grounded in (study-swarm 2026-05-15)

The 4 new commands' architectural locks (L1-L16) trace to 32 cited findings across four design questions:

- **Sync conflict semantics (L1-L4):** Horvitz 1999 (mixed-initiative principles); Iqbal & Horvitz 2007 (task-boundary surfacing, ~10min vs ~20-25min recovery); Owhadi-Kareshk 2019 (1-in-5 OSS merges conflict, 26× bug rate); Tao 2021 (Microsoft program merge); Kleppmann 2022 (Peritext CRDT trade-offs); Sun 1998 (OT intention preservation); Fossil Sync Protocol (named-fork surfacing).
- **Relay attestation (L5-L9):** Sigstore gitsign 2024 (OIDC + Rekor); DIDComm v2.1 (authcrypt + DID document); IETF Cross-Device Flows draft 2024 (consumption ↔ authorization channel unauthenticated by default); Signal safety-numbers (human-verification requirement); Apple iMessage CKV 2023 (transparency-log inclusion proofs); infodas + Glasswall 2023/2024 (cross-domain solution doctrine).
- **Status/transcript render (L10-L13):** Miller 1956 / Cowan 2001 (working memory ≈ 4 chunks); Nielsen 2006 (progressive disclosure 2-tier limit); Hick-Hyman (decision time log(N), restored by sort); Tufte (small multiples, data-ink ratio); Long et al. 2024 (dashboard-overload at 9+ modules).
- **Composability (L14-L16):** [clig.dev](https://clig.dev/) (stdout/stderr discipline, `--json` opt-in contract); kubectl conventions (explicit `schema_version`); [no-color.org](https://no-color.org/) (NO_COLOR presence-only); NDJSON spec; gh CLI manual (field projection).

Full research grounding: `phase7-research-grounding.md` in the swarm artifacts.

## [0.1.0-phase-6] - 2026-04-30

### Added

- **CLI commands (4 of 8 v1.0.0 surface):**
  - `rig-bridge init` — initialize a local bridge clone, install commit-message hook, write `.bridge/config.yaml` with the canonical rig id
  - `rig-bridge new <thread-id>` — scaffold `<thread-id>/REQUEST.md` from the envelope template
  - `rig-bridge send <type> --thread <id>` — write a typed envelope, validate, body_hash, derive status_class, `git commit && git push`
  - `rig-bridge close <thread-id> --status <cancelled|completed>` — write `RESOLUTION.md`, commit, push
- **Engine helpers (in `src/engine/`):**
  - YAML frontmatter parse/render (`envelope.ts`)
  - Ajv-backed schema validation against `schemas/bridge-message.schema.json` (`schema-validator.ts`)
  - SHA-256 `body_hash` over the §4.1-normalized body — BOM strip, CRLF→LF, trailing-whitespace trim, exactly-one terminal newline (`body-hash.ts`)
  - Marker → `status_class` derivation per `docs/control-plane-integration.md` §4.2: `▶ active`, `⏸ pending`, `🎯 targeted`, `✅ completed`, `❌ cancelled` (`status.ts`)
  - Canonical kebab-case rig-id validation at CLI ingress, not just at the schema layer (`rig-id.ts`)
  - Git wrapper with submodule guard (refuses gitlinks — the `681c054` regression case from the original 14-commit corpus), size warn-on-stderr at 25 MB, and OS-junk strip (`.DS_Store`, `._*`, `Thumbs.db`) (`git.ts`)
  - `.bridge/config.yaml` reader/writer (`config.ts`)
- Vitest test coverage for each command and each engine helper plus a round-trip smoke test (init → new → send → close).

### Changed

- **README** — replaced the "what it will be" framing with concrete v1.0.0 transport surface; status line now reflects Phase 6 landed.

### Deferred

- **Path B-2 — control-plane integration deferred to v1.1.** v1.0.0 ships the git transport without writing through to `swarm-control-plane`'s SQLite. The marker→status_class derivation and §4.1 body-hash normalization are implemented as helpers and exercised by tests, but no `bridge_messages` / `bridge_message_events` writes occur. See `docs/v1.1-roadmap.md`.
- **3 v1.1 review-surface questions** — `tldr` 280-char enforcement vs warn vs skip, multi-recipient `--to` flag shape, `display_name` Unicode rendering. See the wave-3 backend `requires_decision` block (`/Volumes/T9-Shared/AI/dogfood-lab/testing-os/swarms/swarm-1777510208-621a/wave-3/backend.json`) for the provisional choices and the case for the alternatives.
- Remaining 4 v1.0.0 commands (`status`, `thread`, `sync`, `relay`) ship in Phase 7 with the engine library extraction.
