# Security Policy

## Supported Versions

Security fixes target the current `1.0.x` release line of `@mcptoolshop/rig-bridge`.

| Version | Supported |
|---------|-----------|
| 1.0.x   | Yes       |
| < 1.0   | No        |

## Reporting a Vulnerability

If you discover a security vulnerability in `rig-bridge`, please report it privately:

1. **Do not** open a public issue.
2. Report privately via [GitHub Security Advisories](https://github.com/mcp-tool-shop-org/rig-bridge/security/advisories/new) or by email at **64996768+mcp-tool-shop@users.noreply.github.com**.
3. Include a description of the vulnerability, steps to reproduce, version affected, and potential impact.

### Response Timeline

| Action | Target |
|--------|--------|
| Acknowledge report | 48 hours |
| Assess severity | 7 days |
| Release fix (critical issues expedited) | 30 days |
| Coordinated public disclosure | Within 90 days (or upon fix release) |

### Disclosure Policy

- Please allow up to 90 days for a coordinated fix and advisory before public disclosure.
- Reporters are credited in the changelog/advisory unless anonymity is requested.
- We will not pursue legal action against good-faith security researchers.

## Scope

This tool operates **locally** against a git remote configured by the operator.

- **Data touched:** the local clone of the bridge repo + `.bridge/config.yaml` (rig identifier + optional display_name) + message files (markdown with YAML frontmatter). No database. No telemetry endpoints.
- **Network egress:** only to the configured git remote (GitHub via HTTPS by default). No other network access.
- **Permissions required:** read/write access to the local bridge repo and `.bridge/` directory; git credentials for push (delegated to the operator's existing git config).
- **No telemetry by default** — rig-bridge does not collect, transmit, or persist any usage data. The only data that leaves the local machine is the commits the operator explicitly pushes.
- **Trust model:** rig-bridge trusts GitHub TLS for transport integrity and trusts the local git config for authorship. It does not sign commits itself; operators can layer GPG/SSH commit signing via existing git mechanisms. The `relay` command requires a configured git signing key and refuses unsigned commits by design.
