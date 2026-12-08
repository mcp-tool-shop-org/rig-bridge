import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bodyHash, normalizeBody } from "./engine/body-hash.js";
import {
  EnvelopeParseError,
  parseEnvelope,
  renderEnvelope,
} from "./engine/envelope.js";
import {
  assertRigId,
  normalizeRigId,
  validateRigId,
} from "./engine/rig-id.js";
import {
  isSupportedMarker,
  markerToStatusClass,
  SUPPORTED_MARKERS,
  UnrecognizedMarkerError,
} from "./engine/status.js";
import { validateFrontmatter } from "./engine/schema-validator.js";
import { verifyHash } from "./engine/verify-hash.js";
import { validateEnvelopeFile } from "./engine/validate-file.js";
import { ConfigError, readConfig, writeConfig } from "./engine/config.js";
import { listThreads } from "./engine/threads.js";
import { findPeerRigs } from "./engine/peer-rigs.js";
import { parseArgs } from "./cli.js";

const TRICKY_CHAR_ARB = fc.constantFrom(
  "a",
  "Z",
  "0",
  "\n",
  "\r",
  "\t",
  " ",
  "-",
  ":",
  "#",
  '"',
  "'",
  "\\",
  "|",
  ">",
  "{",
  "}",
  "[",
  "]",
  "\uFEFF",
  "▶",
  "⏸",
  "🎯",
  "✅",
  "❌",
  "é",
  "а",
);
const TRICKY_STRING_ARB = fc
  .array(TRICKY_CHAR_ARB, { maxLength: 40 })
  .map((chars) => chars.join(""));

const RIG_ID_ARB = fc.stringMatching(/^[a-z][a-z0-9-]{0,24}$/);
const THREAD_ID_ARB = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,24}[a-z0-9]$/);
const HEX64_ARB = fc.stringMatching(/^[0-9a-f]{64}$/);
const SHORT_HEX_ARB = fc.stringMatching(/^[0-9a-f]{7,40}$/);
const MESSAGE_TYPE_ARB = fc.constantFrom(
  "REQUEST",
  "HANDOFF",
  "RESPONSE",
  "ACK",
  "RESOLUTION",
  "STATE",
  "RESULT",
  "RECOVERY",
  "VERIFY",
  "DECISIONS",
);
const MARKER_ARB = fc.constantFrom(...SUPPORTED_MARKERS);

describe("TypeScriptPropertyBasedTesting: rig-bridge fuzz suite", () => {
  describe("body-hash & normalizeBody invariants", () => {
    it("is idempotent, emits LF-only, strips leading BOM, and ends with one newline", () => {
      fc.assert(
        fc.property(fc.string(), (raw) => {
          const norm = normalizeBody(raw);
          expect(normalizeBody(norm)).toBe(norm);
          expect(norm.endsWith("\n")).toBe(true);
          expect(norm.endsWith("\n\n")).toBe(false);
          expect(norm.includes("\r")).toBe(false);
          expect(norm.startsWith("\uFEFF")).toBe(false);
          for (const line of norm.split("\n")) {
            expect(/[ \t]$/.test(line)).toBe(false);
          }

          const hash = bodyHash(raw);
          expect(hash).toMatch(/^[0-9a-f]{64}$/);
          expect(bodyHash(norm)).toBe(hash);
        }),
      );
    });

    it("handles tricky control, YAML, BOM, and emoji characters identically", () => {
      fc.assert(
        fc.property(TRICKY_STRING_ARB, (raw) => {
          const norm = normalizeBody(raw);
          expect(normalizeBody(norm)).toBe(norm);
          expect(norm.endsWith("\n")).toBe(true);
          expect(norm.endsWith("\n\n")).toBe(false);
          expect(norm.includes("\r")).toBe(false);
          expect(norm.startsWith("\uFEFF")).toBe(false);
          expect(bodyHash(raw)).toMatch(/^[0-9a-f]{64}$/);
          expect(bodyHash(norm)).toBe(bodyHash(raw));
        }),
      );
    });

    it("is invariant under CRLF/CR conversion, trailing whitespace, trailing newlines, and leading BOM", () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.string().map((s) => s.replace(/[\r\n\uFEFF]/g, "")),
            { maxLength: 10 },
          ),
          fc.array(fc.constantFrom(" ", "\t", ""), { minLength: 0, maxLength: 5 }),
          fc.nat({ max: 4 }),
          fc.boolean(),
          (lines, wsParts, extraNewlines, addBom) => {
            const ws = wsParts.join("");
            const lf = lines.join("\n");
            const crlfWithNoise =
              (addBom ? "\uFEFF" : "") +
              lines.map((l) => l + ws).join("\r\n") +
              "\r\n".repeat(extraNewlines);
            const crWithNoise =
              lines.map((l) => l + ws).join("\r") + "\r".repeat(extraNewlines);

            // If original first line had a leading BOM we already stripped \uFEFF above.
            expect(bodyHash(crlfWithNoise)).toBe(bodyHash(lf));
            expect(bodyHash(crWithNoise)).toBe(bodyHash(lf));
          },
        ),
      );
    });
  });

  describe("envelope parser & renderer invariants", () => {
    it("parseEnvelope either returns a structured envelope or throws EnvelopeParseError on arbitrary strings and non-strings", () => {
      fc.assert(
        fc.property(fc.oneof(fc.string(), fc.anything()), (raw) => {
          try {
            const env = parseEnvelope(raw as string);
            expect(env.frontmatter).toBeTypeOf("object");
            expect(env.frontmatter).not.toBeNull();
            expect(Array.isArray(env.frontmatter)).toBe(false);
            expect(env.body).toBe(normalizeBody(env.body));
          } catch (e) {
            expect(e).toBeInstanceOf(EnvelopeParseError);
          }
        }),
      );
    });

    it("renderEnvelope -> parseEnvelope round-trips frontmatter and normalized body", () => {
      const safeKeyArb = fc
        .stringMatching(/^[a-z][a-z0-9_]{0,16}$/)
        .filter((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype");
      const fmStringArb = fc.oneof(
        fc.string({ unit: "grapheme" }),
        fc.string(),
        TRICKY_STRING_ARB,
        fc.constantFrom("---", "\n---\n", "null", "true", "false", "123", ""),
      );
      const fmValArb = fc.oneof(
        fmStringArb,
        fc.integer(),
        fc.boolean(),
        fc.constant(null),
        fc.array(fmStringArb, { maxLength: 4 }),
      );
      const fmArb = fc.dictionary(safeKeyArb, fmValArb, {
        minKeys: 1,
        maxKeys: 8,
      });

      fc.assert(
        fc.property(fmArb, fc.string(), (frontmatter, rawBody) => {
          const rendered = renderEnvelope({ frontmatter, body: rawBody });
          const reparsed = parseEnvelope(rendered);
          expect(reparsed.frontmatter).toEqual(frontmatter);
          expect(reparsed.body).toBe(normalizeBody(rawBody));
          expect(bodyHash(reparsed.body)).toBe(bodyHash(rawBody));
        }),
      );
    });
  });

  describe("rig-id normalization & validation invariants", () => {
    it("accepts only canonical kebab-case slugs and rejects everything else without throwing", () => {
      fc.assert(
        fc.property(fc.anything(), (val) => {
          const res = validateRigId(val);
          const expectedValid =
            typeof val === "string" && /^[a-z][a-z0-9-]*$/.test(val);
          expect(res.ok).toBe(expectedValid);
          if (!res.ok) {
            expect(res.reason.length).toBeGreaterThan(0);
            const match = /Did you mean "([^"]+)"\?/.exec(res.reason);
            if (match) {
              expect(validateRigId(match[1]).ok).toBe(true);
            }
            expect(() => assertRigId(val)).toThrow();
          } else {
            expect(assertRigId(val)).toBe(val);
          }
        }),
      );
    });

    it("normalizeRigId canonicalizes uppercase and outer whitespace of valid slugs", () => {
      fc.assert(
        fc.property(
          RIG_ID_ARB,
          fc.stringMatching(/^[ \t]{0,4}$/),
          fc.stringMatching(/^[ \t]{0,4}$/),
          (id, lead, tail) => {
            const mutated = `${lead}${id.toUpperCase()}${tail}`;
            const norm = normalizeRigId(mutated);
            expect(norm).toBe(id);
            expect(validateRigId(norm).ok).toBe(true);
          },
        ),
      );
    });
  });

  describe("status marker derivation invariants", () => {
    it("maps every canonical marker + arbitrary whitespace/prose to its StatusClass", () => {
      fc.assert(
        fc.property(
          fc.stringMatching(/^[ \t]{0,4}$/),
          MARKER_ARB,
          fc.string(),
          (ws, marker, tail) => {
            expect(isSupportedMarker(marker)).toBe(true);
            const cls = markerToStatusClass(`${ws}${marker}${tail}`);
            expect([
              "active",
              "pending",
              "targeted",
              "completed",
              "cancelled",
            ]).toContain(cls);
          },
        ),
      );
    });

    it("throws UnrecognizedMarkerError when first non-whitespace glyph is not a marker", () => {
      const nonMarkerChar = fc
        .string({ minLength: 1, maxLength: 12 })
        .filter((s) => {
          const trimmed = s.replace(/^\s+/, "");
          if (trimmed.length === 0) return true;
          const first = trimmed[Symbol.iterator]().next().value ?? "";
          return !isSupportedMarker(first);
        });

      fc.assert(
        fc.property(nonMarkerChar, (status) => {
          expect(() => markerToStatusClass(status)).toThrow(
            UnrecognizedMarkerError,
          );
        }),
      );
    });
  });

  describe("schema-validator invariants", () => {
    it("accepts generated schema-compliant envelopes across all types and optional fields", () => {
      const validEnvelopeFmArb = fc.record(
        {
          from: RIG_ID_ARB,
          to: fc.oneof(
            RIG_ID_ARB,
            fc.array(RIG_ID_ARB, { minLength: 1, maxLength: 4 }),
          ),
          date: fc.constantFrom("2026-12-08", "2026-12-08T15:30:00Z"),
          status: fc
            .tuple(MARKER_ARB, fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0))
            .map(([m, prose]) => `${m} ${prose.replace(/\r/g, " ")}`),
          type: MESSAGE_TYPE_ARB,
          thread: THREAD_ID_ARB,
          display_name: fc.option(
            fc.string({ minLength: 1, maxLength: 80 }),
            { nil: undefined },
          ),
          tldr: fc.option(fc.string({ minLength: 1, maxLength: 300 }), {
            nil: undefined,
          }),
          references: fc.option(
            fc.uniqueArray(SHORT_HEX_ARB, { maxLength: 4 }),
            { nil: undefined },
          ),
          body_hash: fc.option(HEX64_ARB, { nil: undefined }),
          in_reply_to: fc.option(HEX64_ARB, { nil: undefined }),
          attested_by: fc.option(
            fc.string({ minLength: 1, maxLength: 64 }),
            { nil: undefined },
          ),
          attested_at: fc.option(
            fc.constant("2026-12-08T15:30:00.123Z"),
            { nil: undefined },
          ),
          nonce: fc.option(
            fc.string({ minLength: 1, maxLength: 64 }),
            { nil: undefined },
          ),
        },
        { requiredKeys: ["from", "to", "date", "status", "type", "thread"] },
      );

      fc.assert(
        fc.property(validEnvelopeFmArb, (fm) => {
          const clean: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(fm)) {
            if (v !== undefined) clean[k] = v;
          }
          const res = validateFrontmatter(clean);
          expect(res.valid).toBe(true);
        }),
      );
    });

    it("never throws on arbitrary non-envelope payloads", () => {
      fc.assert(
        fc.property(fc.anything(), (payload) => {
          const res = validateFrontmatter(payload);
          expect(typeof res.valid).toBe("boolean");
        }),
      );
    });
  });

  describe("CLI parseArgs invariants", () => {
    it("never mutates Object.prototype and preserves BOOLEAN_FLAGS allowlist", () => {
      const tokenArb = fc.oneof(
        fc.constantFrom(
          "--force",
          "--no-push",
          "--json",
          "--wide",
          "--auto",
          "--no-color",
          "--to",
          "--ref",
          "--thread",
          "--status",
          "--rig-id",
          "--__proto__",
        ),
        fc.string({ minLength: 1, maxLength: 24 }),
      );

      fc.assert(
        fc.property(fc.array(tokenArb, { maxLength: 20 }), (argv) => {
          try {
            const parsed = parseArgs(argv);
            for (const bFlag of [
              "--force",
              "--no-push",
              "--json",
              "--wide",
              "--auto",
              "--no-color",
            ]) {
              if (bFlag in parsed.flags) {
                expect(parsed.flags[bFlag]).toBe(true);
              }
            }
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
          } catch (e) {
            expect((e as Error).message).toMatch(/flag --(to|ref) requires a value/);
          }
        }),
      );
    });
  });

  describe("disk-backed config, verifyHash, validateEnvelopeFile, listThreads, findPeerRigs", () => {
    let tempDir: string;

    beforeAll(() => {
      tempDir = mkdtempSync(join(tmpdir(), "rig-bridge-fuzz-"));
    });

    afterAll(() => {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 });
    });

    it("writeConfig -> readConfig round-trips valid configs and rejects arbitrary corrupt YAML", () => {
      fc.assert(
        fc.property(
          RIG_ID_ARB,
          fc.option(
            fc.string({ maxLength: 80 }).map((s) => s.replace(/\r/g, "\n")),
            { nil: undefined },
          ),
          (rigId, displayName) => {
            const cfg = {
              rig_id: rigId,
              ...(displayName !== undefined ? { display_name: displayName } : {}),
            };
            writeConfig(tempDir, cfg, { force: true });
            const loaded = readConfig(tempDir);
            expect(loaded.rig_id).toBe(rigId);
            if (displayName !== undefined) {
              expect(loaded.display_name).toBe(displayName);
            }
          },
        ),
        { numRuns: 30 },
      );

      fc.assert(
        fc.property(fc.string(), (corruptYaml) => {
          mkdirSync(join(tempDir, ".bridge"), { recursive: true });
          writeFileSync(join(tempDir, ".bridge", "config.yaml"), corruptYaml, "utf8");
          try {
            const cfg = readConfig(tempDir);
            expect(validateRigId(cfg.rig_id).ok).toBe(true);
          } catch (e) {
            expect(e).toBeInstanceOf(ConfigError);
          }
        }),
        { numRuns: 40 },
      );
    });

    it("verifyHash and validateEnvelopeFile verify rendered envelopes and detect body tampering", () => {
      const envFile = join(tempDir, "FUZZ-ENVELOPE.md");

      fc.assert(
        fc.property(
          RIG_ID_ARB,
          RIG_ID_ARB,
          THREAD_ID_ARB,
          MESSAGE_TYPE_ARB,
          MARKER_ARB,
          fc.string(),
          (fromRig, toRig, threadId, msgType, marker, rawBody) => {
            const hash = bodyHash(rawBody);
            const frontmatter = {
              from: fromRig,
              to: toRig,
              date: "2026-12-08",
              status: `${marker} fuzz status`,
              type: msgType,
              thread: threadId,
              body_hash: hash,
            };
            const text = renderEnvelope({ frontmatter, body: rawBody });
            writeFileSync(envFile, text, "utf8");

            const vHash = verifyHash(envFile);
            expect(vHash.ok).toBe(true);
            expect(vHash.actual).toBe(hash);

            const report = validateEnvelopeFile(envFile);
            expect(report.valid).toBe(true);
            expect(report.errors).toEqual([]);

            // Tamper body with non-whitespace content -> must fail both checks.
            writeFileSync(envFile, text + "\ntampered-line\n", "utf8");
            const tamperedHash = verifyHash(envFile);
            expect(tamperedHash.ok).toBe(false);
            expect(tamperedHash.reason).toBe("body_hash_mismatch");

            const tamperedReport = validateEnvelopeFile(envFile);
            expect(tamperedReport.valid).toBe(false);
            expect(
              tamperedReport.errors.some((e) => e.kind === "body_hash_mismatch"),
            ).toBe(true);
          },
        ),
        { numRuns: 30 },
      );
    });

    it("listThreads and findPeerRigs tolerate corrupt files and exclude plumbing directories", () => {
      const bridgeRoot = join(tempDir, "bridge-scan");
      mkdirSync(join(bridgeRoot, ".git"), { recursive: true });
      mkdirSync(join(bridgeRoot, "node_modules"), { recursive: true });
      mkdirSync(join(bridgeRoot, "dist"), { recursive: true });
      mkdirSync(join(bridgeRoot, "thread-fuzz"), { recursive: true });
      writeFileSync(join(bridgeRoot, "dist", "HANDOFF.md"), "not-a-thread", "utf8");

      fc.assert(
        fc.property(
          RIG_ID_ARB,
          RIG_ID_ARB,
          fc.string(),
          (selfRig, peerRig, corruptContent) => {
            fc.pre(selfRig !== peerRig);
            writeFileSync(
              join(bridgeRoot, "thread-fuzz", "CORRUPT.md"),
              corruptContent,
              "utf8",
            );
            const validText = renderEnvelope({
              frontmatter: {
                from: peerRig,
                to: selfRig,
                date: "2026-12-08",
                status: "▶ active",
                type: "HANDOFF",
                thread: "thread-fuzz",
                body_hash: bodyHash("hello"),
              },
              body: "hello",
            });
            writeFileSync(
              join(bridgeRoot, "thread-fuzz", "HANDOFF.md"),
              validText,
              "utf8",
            );

            const threads = listThreads(bridgeRoot);
            expect(threads.some((t) => t.thread_id === "dist")).toBe(false);
            expect(threads.some((t) => t.thread_id === "thread-fuzz")).toBe(true);

            const peers = findPeerRigs(bridgeRoot, selfRig);
            expect(peers.some((p) => p.rig_id === selfRig)).toBe(false);
            expect(peers.some((p) => p.rig_id === peerRig)).toBe(true);
          },
        ),
        { numRuns: 20 },
      );
    });
  });
});
