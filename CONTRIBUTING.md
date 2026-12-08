# Contributing to rig-bridge

Thank you for contributing to `mcp-tool-shop-org/rig-bridge` (`@mcptoolshop/rig-bridge`).

## Development Setup

### Prerequisites

- **Node.js:** `>= 20.11.0` (CI tests on Node 22)
- **npm:** `>= 10.0.0`
- **git:** required on `PATH` for engine and CLI integration tests

### Local Verification

1. Install dependencies from the committed lockfile:

   ```bash
   npm ci
   ```

2. Typecheck, build, and run the full test suite (including `fast-check` property-based fuzz tests):

   ```bash
   npm run verify
   ```

3. Run dependency and architecture checks:

   ```bash
   npm audit --audit-level=high
   npm audit --audit-level=high --prefix site
   npx --yes @dogfood-lab/atlas@1.28.0 check
   ```

4. If modifying the landing site under `site/`:

   ```bash
   npm ci --prefix site
   npm run build --prefix site
   ```

### Fuzzing & Property-Based Testing

- Property-based fuzz tests live in `src/` alongside the test suite and use `fast-check` to exercise envelope parsing/rendering, body normalization & SHA-256 drift detection, rig-id normalization/validation, status marker derivation, frontmatter schema validation, and CLI argument parsing.
- Tests must never perform live network or cross-rig writes; all git/filesystem tests operate inside isolated temporary directories.

## Pull Request Guidelines

- Keep changes focused and ensure `npm run verify` and `npx --yes @dogfood-lab/atlas@1.28.0 check` pass with zero failures.
- Do not include personal names, local home paths, tokens, or secrets in code, tests, or fixtures.
- Update `atlas/` via `npx --yes @dogfood-lab/atlas@1.28.0 map` if module boundaries or source layout change.
- Report security vulnerabilities privately per [SECURITY.md](SECURITY.md) rather than opening a public issue.
