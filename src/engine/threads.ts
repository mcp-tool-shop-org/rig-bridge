// listThreads — directory-scan helper that returns per-thread summaries
// for the Phase 7 `status` command and any v1.1 control-plane consumer
// that needs an at-a-glance picture of the bridge.
//
// Architectural lock L10 (Phase 7 study swarm, 2026-05-15) constrains the
// status surface to 4-5 columns sorted by recency desc. Hick's Law L10 is
// load-bearing here: any caller that renders a table from this output
// must respect the recency-first ordering this helper guarantees.
//
// Architectural lock L12 (small-multiples thread rendering) also reads
// this same per-envelope shape — `thread <id>` and `status` therefore
// share a single source-of-truth derivation: parse the envelope, read
// its frontmatter, map to ThreadSummary.
//
// Stability contract: ThreadSummary + EnvelopeRef are part of the v1.1
// engine API surface. Renames or signature changes are breaking; new
// optional fields are additive and allowed.
//
// Cross-platform: thread directories are listed via readdirSync and
// joined with `node:path` join so Windows path separators are handled
// uniformly. The thread-id pattern matches the schema's pattern
// (`^[a-z0-9][a-z0-9-]*[a-z0-9]$`) to filter out repository plumbing
// directories such as `.git`, `.bridge`, `node_modules`, and `dist`.

import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { readEnvelopeHeader } from "./envelope.js";
import { markerToStatusClass, type StatusClass } from "./status.js";

// Thread-id pattern — must match the schema's pattern from
// schemas/bridge-message.schema.json (the `thread` field's `pattern`
// constraint). Centralizing the pattern here means any future relaxation
// or tightening on the wire travels with this helper too.
const THREAD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export interface EnvelopeRef {
  filename: string;
  type: string; // HANDOFF, RESPONSE, RESOLUTION, etc.
  date: string; // YYYY-MM-DD or full ISO timestamp (whatever the frontmatter carried)
  from: string;
  to: string | string[];
}

export interface ThreadSummary {
  thread_id: string;
  envelope_count: number; // total envelope files (REQUEST, HANDOFF, RESPONSE, ACK, RESOLUTION, …)
  is_closed: boolean; // RESOLUTION.md present?
  latest_envelope: EnvelopeRef;
  status_class: StatusClass; // derived from the latest envelope's status marker
  last_modified: Date;
}

// Internal — read a single envelope into a ref-or-null tuple. Parse and
// I/O failures are silenced into nulls so a single corrupt file in a
// thread directory doesn't tank the whole listing. The caller dedupes
// nulls. This is deliberately tolerant — Phase 7's `status` is meant
// to glance, not validate the corpus.
// Canonical envelope filenames produced by `rig-bridge new`, `send`, `close`,
// and `relay` (envelope-spec §2.3). Used on discarded historical files during
// metadata scans so we avoid opening/reading hundreds of NTFS files just to
// count them; non-canonical `.md` files (e.g. `BROKEN.md`, `notes.md`) and
// every thread's latest candidate are still read and validated.
const CANONICAL_ENVELOPE_RE =
  /^(?:REQUEST|HANDOFF|RESPONSE|ACK|RESOLUTION|STATE|RESULT|RECOVERY|VERIFY|DECISIONS)(?:-\d+)?\.md$|^RELAY-[0-9A-Z]+\.md$/;
const MIN_ENVELOPE_BYTES = 8;

interface EnvelopeCandidate {
  filename: string;
  full: string;
  mtime: Date;
  mtimeMs: number;
  size: number;
}

const FENCE_BYTES = Buffer.from("---", "ascii");
const HEADER_PROBE_SIZE = 4096;

// Lightweight frontmatter-fence check for historical (non-latest) envelopes
// that only need to be counted toward `envelope_count`. Reuses a single read
// buffer and avoids invoking the full YAML parser on discarded envelopes.
function hasEnvelopeFrontmatter(
  filePath: string,
  probeBuf: Buffer,
): boolean {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return false;
  }
  try {
    let bytesRead = 0;
    let buf = probeBuf;
    let offset = 0;
    while (true) {
      const n = readSync(fd, buf, offset, buf.length - offset, null);
      bytesRead += n;
      offset = bytesRead;

      let start = 0;
      // Skip optional leading UTF-8 BOM(s) (0xEF 0xBB 0xBF).
      while (
        start + 2 < bytesRead &&
        buf[start] === 0xef &&
        buf[start + 1] === 0xbb &&
        buf[start + 2] === 0xbf
      ) {
        start += 3;
      }

      if (bytesRead - start < 4) {
        if (n === 0) return false;
        continue;
      }

      if (
        buf[start] !== FENCE_BYTES[0] ||
        buf[start + 1] !== FENCE_BYTES[1] ||
        buf[start + 2] !== FENCE_BYTES[2]
      ) {
        return false;
      }

      let afterOpen = start + 3;
      if (buf[afterOpen] === 0x0d /* \r */) {
        if (afterOpen + 1 < bytesRead && buf[afterOpen + 1] === 0x0a /* \n */) {
          afterOpen += 2;
        } else {
          afterOpen += 1;
        }
      } else if (buf[afterOpen] === 0x0a /* \n */) {
        afterOpen += 1;
      } else {
        return false;
      }

      // Search for a closing `---` line after at least one non-empty line.
      let lineStart = afterOpen;
      let sawContent = false;
      while (lineStart < bytesRead) {
        let lineEnd = lineStart;
        while (
          lineEnd < bytesRead &&
          buf[lineEnd] !== 0x0a &&
          buf[lineEnd] !== 0x0d
        ) {
          lineEnd++;
        }
        const terminated = lineEnd < bytesRead;
        if (!terminated && n > 0) {
          break;
        }
        if (
          lineEnd - lineStart === 3 &&
          buf[lineStart] === FENCE_BYTES[0] &&
          buf[lineStart + 1] === FENCE_BYTES[1] &&
          buf[lineStart + 2] === FENCE_BYTES[2]
        ) {
          return sawContent;
        }
        if (lineEnd > lineStart) {
          sawContent = true;
        }
        if (!terminated) return false;
        if (
          buf[lineEnd] === 0x0d &&
          lineEnd + 1 < bytesRead &&
          buf[lineEnd + 1] === 0x0a
        ) {
          lineStart = lineEnd + 2;
        } else {
          lineStart = lineEnd + 1;
        }
      }

      if (n === 0) return false;
      if (offset === buf.length) {
        // Rare >4KB frontmatter on a historical envelope — grow locally.
        const grown = Buffer.allocUnsafe(buf.length * 2);
        buf.copy(grown, 0, 0, bytesRead);
        buf = grown;
      }
    }
  } finally {
    closeSync(fd);
  }
}

function parseEnvelopeRef(
  filename: string,
  fm: Record<string, unknown>,
): { ref: EnvelopeRef; status: string | null } {
  const type = typeof fm.type === "string" ? fm.type : "";
  const date = typeof fm.date === "string" ? fm.date : "";
  const from = typeof fm.from === "string" ? fm.from : "";
  let to: string | string[] = "";
  if (typeof fm.to === "string") to = fm.to;
  else if (Array.isArray(fm.to)) {
    to = fm.to.filter((x): x is string => typeof x === "string");
  }
  const status = typeof fm.status === "string" ? fm.status : null;
  return { ref: { filename, type, date, from, to }, status };
}

// Default fallback when the latest envelope's status marker is not one
// of the canonical five (▶ ⏸ 🎯 ✅ ❌). The bridge's wire enforces
// these via the schema, but `listThreads` runs against on-disk content
// that may pre-date schema enforcement (Phase 0 corpus) — fall back to
// "active" so the column never crashes a status render. Status-class
// derivation is best-effort here.
const FALLBACK_STATUS_CLASS: StatusClass = "active";

export function listThreads(bridgeRoot: string): ThreadSummary[] {
  // The bridgeRoot must exist and be a directory; otherwise return [].
  // We don't throw — `status` callers typically run from a fresh repo
  // that has never had a thread, and the empty-list answer is correct.
  let entries: string[];
  try {
    entries = readdirSync(bridgeRoot);
  } catch {
    return [];
  }

  const summaries: ThreadSummary[] = [];
  const probeBuf = Buffer.allocUnsafe(HEADER_PROBE_SIZE);

  for (const entry of entries) {
    // Skip dotfiles/dotdirs — `.git`, `.bridge`, anything hidden.
    if (entry.startsWith(".")) continue;
    // Skip known plumbing dirs by name. The thread-id pattern alone
    // would reject `node_modules` and `dist` (underscore in
    // node_modules; "dist" passes the pattern but is excluded
    // explicitly so a bridge repo with a build dir doesn't surface a
    // ghost thread). This list is short by design — the bridge root
    // is meant to contain thread dirs and `.bridge/`.
    if (entry === "node_modules" || entry === "dist") continue;
    if (!THREAD_ID_PATTERN.test(entry)) continue;

    const threadDir = join(bridgeRoot, entry);
    let st;
    try {
      st = statSync(threadDir);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;

    let files: string[];
    try {
      files = readdirSync(threadDir);
    } catch {
      continue;
    }

    // Collect metadata only for .md files, tracking RESOLUTION.md presence
    // without an extra existsSync syscall.
    let isClosed = false;
    const candidates: EnvelopeCandidate[] = [];
    for (const f of files) {
      if (f === "RESOLUTION.md") isClosed = true;
      if (!f.endsWith(".md")) continue;
      const full = join(threadDir, f);
      let fst;
      try {
        fst = statSync(full);
      } catch {
        continue;
      }
      if (!fst.isFile()) continue;
      candidates.push({
        filename: f,
        full,
        mtime: fst.mtime,
        mtimeMs: fst.mtime.getTime(),
        size: fst.size,
      });
    }
    if (candidates.length === 0) continue;

    // Sort candidates newest-first (mtime desc, filename desc tiebreak) BEFORE
    // reading any file contents, so full YAML frontmatter parsing runs ONLY on
    // the winning latest envelope (falling back only if it fails to parse).
    candidates.sort((a, b) => {
      if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
      return a.filename > b.filename ? -1 : a.filename < b.filename ? 1 : 0;
    });

    let latestCandidate: EnvelopeCandidate | null = null;
    let latestParsed: { ref: EnvelopeRef; status: string | null } | null = null;
    let winnerIndex = -1;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      try {
        const fm = readEnvelopeHeader(c.full);
        latestCandidate = c;
        latestParsed = parseEnvelopeRef(c.filename, fm);
        winnerIndex = i;
        break;
      } catch {
        // Corrupt or non-envelope .md file — try the next candidate.
      }
    }
    if (!latestCandidate || !latestParsed) continue;

    // Count remaining historical envelopes without opening canonical files
    // (avoiding N× NTFS open/read/close syscalls + YAML parses). Non-canonical
    // `.md` files still go through the lightweight frontmatter-fence probe.
    let envelopeCount = 1;
    for (let i = winnerIndex + 1; i < candidates.length; i++) {
      const c = candidates[i];
      if (c.size < MIN_ENVELOPE_BYTES) continue;
      if (
        CANONICAL_ENVELOPE_RE.test(c.filename) ||
        hasEnvelopeFrontmatter(c.full, probeBuf)
      ) {
        envelopeCount++;
      }
    }

    let statusClass: StatusClass = FALLBACK_STATUS_CLASS;
    if (latestParsed.status) {
      try {
        statusClass = markerToStatusClass(latestParsed.status);
      } catch {
        // Unknown marker — keep fallback. status's
        // UnrecognizedMarkerError is the gate for write paths; here
        // we degrade gracefully on read.
      }
    }

    summaries.push({
      thread_id: entry,
      envelope_count: envelopeCount,
      is_closed: isClosed,
      latest_envelope: latestParsed.ref,
      status_class: statusClass,
      last_modified: latestCandidate.mtime,
    });
  }

  // L10: recency-first ordering. Lower-precision tiebreak on thread_id
  // alphabetic-asc so equal-mtime threads sort deterministically.
  summaries.sort((a, b) => {
    if (a.last_modified.getTime() !== b.last_modified.getTime()) {
      return b.last_modified.getTime() - a.last_modified.getTime();
    }
    return a.thread_id < b.thread_id ? -1 : a.thread_id > b.thread_id ? 1 : 0;
  });

  return summaries;
}
