// Envelope (frontmatter + body) parser and renderer.
//
// Per docs/envelope-spec.md §3: every message file begins with a YAML
// frontmatter block delimited by `---` lines, immediately followed by the
// markdown body. The frontmatter is the envelope; the body is freeform.

import { closeSync, openSync, readSync } from "node:fs";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { normalizeBody } from "./body-hash.js";

const FENCE = "---";
const DEFAULT_HEADER_CHUNK_BYTES = 4096;

// 50 MB body-size guard for parseEnvelope. Envelopes are intended for
// short, structured handoffs; anything larger almost certainly means an
// operator accidentally piped a binary or a giant log into --body-file.
// Surfacing the cap with a clear ceiling + workaround beats letting Node
// run out of memory inside the parser. See B-ENG-001.
const MAX_ENVELOPE_BYTES = 50 * 1024 * 1024;

export interface Envelope {
  frontmatter: Record<string, unknown>;
  body: string;
}

export class EnvelopeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeParseError";
  }
}

interface FrontmatterBounds {
  fmStart: number;
  fmEnd: number;
  bodyStart: number;
}

// Read the next line boundary starting at `pos`, handling CRLF, lone CR,
// and LF identically to `replace(/\r\n?/g, "\n").split("\n")` without
// allocating a copy of the whole string or splitting the body.
function scanLine(
  text: string,
  pos: number,
): { lineEnd: number; nextStart: number; terminated: boolean } {
  const len = text.length;
  let i = pos;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 10 /* \n */) {
      return { lineEnd: i, nextStart: i + 1, terminated: true };
    }
    if (ch === 13 /* \r */) {
      const next = i + 1 < len && text.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
      return { lineEnd: i, nextStart: next, terminated: true };
    }
    i++;
  }
  return { lineEnd: len, nextStart: len, terminated: false };
}

// Locate frontmatter fences inside `text`. When `allowIncomplete` is true,
// returns `null` if the end of the current chunk is reached before the
// closing fence line is terminated (so streaming header reads can grow).
function findFrontmatterBounds(
  text: string,
  allowIncomplete: boolean,
): FrontmatterBounds | null {
  const len = text.length;
  let pos = 0;
  // Tolerate leading BOM(s) (per §4.1, leading BOMs are normalized away in body
  // hashing — a frontmatter parse that hits a BOM-prefixed file would
  // otherwise fail to match the opening fence).
  while (pos < len && text.charCodeAt(pos) === 0xfeff) {
    pos++;
  }
  if (allowIncomplete && pos === len) {
    return null;
  }

  const first = scanLine(text, pos);
  if (allowIncomplete && !first.terminated) {
    return null;
  }
  if (text.slice(pos, first.lineEnd) !== FENCE) {
    throw new EnvelopeParseError(
      "envelope must begin with a '---' frontmatter fence",
    );
  }
  if (!first.terminated) {
    throw new EnvelopeParseError(
      "envelope frontmatter has no closing '---' fence",
    );
  }

  const fmStart = first.nextStart;
  let lineStart = fmStart;
  while (true) {
    const line = scanLine(text, lineStart);
    if (allowIncomplete && !line.terminated) {
      return null;
    }
    if (text.slice(lineStart, line.lineEnd) === FENCE) {
      return { fmStart, fmEnd: lineStart, bodyStart: line.nextStart };
    }
    if (!line.terminated) {
      throw new EnvelopeParseError(
        "envelope frontmatter has no closing '---' fence",
      );
    }
    lineStart = line.nextStart;
  }
}

function parseFrontmatterSlice(
  text: string,
  bounds: FrontmatterBounds,
): Record<string, unknown> {
  const yamlBlock = text.slice(bounds.fmStart, bounds.fmEnd).replace(/\r\n?/g, "\n");
  let frontmatter: unknown;
  try {
    frontmatter = yamlParse(yamlBlock);
  } catch (e) {
    throw new EnvelopeParseError(
      `frontmatter YAML parse failed: ${(e as Error).message}`,
    );
  }
  if (frontmatter === null || frontmatter === undefined) {
    throw new EnvelopeParseError("frontmatter is empty");
  }
  if (typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    throw new EnvelopeParseError("frontmatter must be a YAML mapping");
  }
  return frontmatter as Record<string, unknown>;
}

/**
 * Parse only the YAML frontmatter of an envelope string without scanning
 * or normalizing the markdown body.
 */
export function parseEnvelopeHeader(raw: string): Record<string, unknown> {
  if (typeof raw !== "string") {
    throw new EnvelopeParseError(
      `envelope must be a string, got ${typeof raw}`,
    );
  }
  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength > MAX_ENVELOPE_BYTES) {
    const sizeMB = (byteLength / (1024 * 1024)).toFixed(1);
    throw new EnvelopeParseError(
      `body exceeds 50MB cap (got ${sizeMB}MB). For large payloads, ` +
        `store externally and reference by URL or commit SHA in the ` +
        `envelope tldr.`,
    );
  }
  const bounds = findFrontmatterBounds(raw, false)!;
  return parseFrontmatterSlice(raw, bounds);
}

/**
 * Read and parse only the YAML frontmatter of an envelope file on disk.
 * Reads an initial chunk (4 KB by default) and grows only when the closing
 * `---` fence has not yet been reached, avoiding full-body reads during
 * metadata scans (e.g., `listThreads`, `findPeerRigs`, `status`).
 */
export function readEnvelopeHeader(
  filePath: string,
  initialChunkBytes = DEFAULT_HEADER_CHUNK_BYTES,
): Record<string, unknown> {
  const chunkSize = Math.max(64, Math.floor(initialChunkBytes));
  const fd = openSync(filePath, "r");
  try {
    let chunkCap = chunkSize;
    let totalBytes = 0;
    let buffer = Buffer.allocUnsafe(chunkCap);

    while (true) {
      if (totalBytes === buffer.length) {
        if (totalBytes >= MAX_ENVELOPE_BYTES) {
          const sizeMB = (totalBytes / (1024 * 1024)).toFixed(1);
          throw new EnvelopeParseError(
            `frontmatter exceeds 50MB cap (read ${sizeMB}MB without closing '---' fence).`,
          );
        }
        chunkCap = Math.min(chunkCap * 2, MAX_ENVELOPE_BYTES - totalBytes);
        const grown = Buffer.allocUnsafe(totalBytes + chunkCap);
        buffer.copy(grown, 0, 0, totalBytes);
        buffer = grown;
      }

      const bytesRead = readSync(
        fd,
        buffer,
        totalBytes,
        buffer.length - totalBytes,
        null,
      );
      if (bytesRead === 0) {
        const text = buffer.toString("utf8", 0, totalBytes);
        const bounds = findFrontmatterBounds(text, false)!;
        return parseFrontmatterSlice(text, bounds);
      }

      totalBytes += bytesRead;
      const text = buffer.toString("utf8", 0, totalBytes);
      const bounds = findFrontmatterBounds(text, true);
      if (bounds !== null) {
        return parseFrontmatterSlice(text, bounds);
      }
    }
  } finally {
    closeSync(fd);
  }
}

export function parseEnvelope(raw: string): Envelope {
  if (typeof raw !== "string") {
    throw new EnvelopeParseError(
      `envelope must be a string, got ${typeof raw}`,
    );
  }
  // Body-size guard (B-ENG-001). Measure UTF-8 byte length so the cap is
  // physical, not character-count: a 50MB cap on string.length would let
  // a 100MB-on-disk file slip through if it's full of 2-byte chars. Use
  // Buffer.byteLength to avoid building an intermediate Buffer.
  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength > MAX_ENVELOPE_BYTES) {
    const sizeMB = (byteLength / (1024 * 1024)).toFixed(1);
    throw new EnvelopeParseError(
      `body exceeds 50MB cap (got ${sizeMB}MB). For large payloads, ` +
        `store externally and reference by URL or commit SHA in the ` +
        `envelope tldr.`,
    );
  }

  const bounds = findFrontmatterBounds(raw, false)!;
  const frontmatter = parseFrontmatterSlice(raw, bounds);

  // Body-side normalization is performed exactly once via the canonical
  // normalizeBody implementation (per docs/control-plane-integration.md §4.1).
  const rawBody = raw.slice(bounds.bodyStart);
  const body = normalizeBody(rawBody);
  return { frontmatter, body };
}

export function renderEnvelope(env: Envelope): string {
  const yamlText = yamlStringify(env.frontmatter, {
    lineWidth: 0,
    defaultStringType: "PLAIN",
    defaultKeyType: "PLAIN",
  });
  const yamlBlock = yamlText.endsWith("\n")
    ? yamlText.slice(0, -1)
    : yamlText;
  // Apply §4.1 normalization to the body before emitting. This makes the
  // round-trip invariant hold by construction: a sender that runs the body
  // through bodyHash() and then renderEnvelope() writes the exact bytes the
  // hash was taken over. normalizeBody guarantees exactly one terminal
  // newline, so no separate trailing-newline fix-up is needed.
  const body = normalizeBody(env.body);
  return `${FENCE}\n${yamlBlock}\n${FENCE}\n${body}`;
}
