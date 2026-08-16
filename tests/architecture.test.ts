import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Architecture boundary enforcement.
 *
 * The analyzer's value comes from being exact, deterministic, and offline: it is
 * a pure function from Rule IR to findings. That guarantee is easy to state and
 * easy to erode accidentally with one convenient import, so it is enforced by a
 * test rather than by discipline.
 *
 * See .kiro/steering/tech.md — "Architecture boundaries".
 */

// fileURLToPath, not URL.pathname: pathname leaves percent-encoding intact, so
// any directory containing a space silently resolves to a path that does not
// exist. The self-check at the bottom of this file exists because that failure
// mode makes the whole boundary check pass vacuously.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function tsFilesUnder(dir: string): string[] {
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    return []; // directory not created yet
  }
  if (!stat.isDirectory()) return [];

  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFilesUnder(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * Module specifiers imported by a file.
 *
 * Covers four forms, because missing any of them makes the guard worthless. A bare
 * side-effect import (`import 'openai'`) has no `from` clause, and that is exactly how a
 * provider dependency would arrive unnoticed — an earlier version of this scanner only
 * matched `from` and silently passed a planted violation.
 */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g, // import x from 'y' / export * from 'y'
    /\bimport\s+['"]([^'"]+)['"]/g, // import 'y'  (side effect only)
    /\bimport\s*\(\s*['"]([^'"]+)['"]/g, // await import('y')
    /\brequire\s*\(\s*['"]([^'"]+)['"]/g, // require('y')
  ];

  const specifiers = new Set<string>();
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const spec = m[1];
      if (spec !== undefined) specifiers.add(spec);
    }
  }
  return [...specifiers];
}

const PURE_DIRS = ['core/ir', 'core/analyzer'];

/** Anything that would make the analyzer non-deterministic or non-offline. */
const FORBIDDEN = [
  // Matches "extraction" as well as "extractor". The narrower spelling would have
  // silently permitted src/extraction, which is exactly the boundary this guards.
  { pattern: /extract/, why: 'the analyzer must not depend on the fuzzy extraction layer' },
  { pattern: /^node:fs$|^node:fs\//, why: 'the analyzer must not perform file I/O' },
  { pattern: /^node:http|^node:https|^undici$|^node-fetch$/, why: 'the analyzer must not touch the network' },
  { pattern: /openai|anthropic|@aws-sdk/, why: 'the analyzer must not call an LLM or a cloud service' },
];

/**
 * Network and model-provider access is confined to the extraction layer.
 *
 * Extraction is the only fuzzy, online component. Keeping every provider SDK and raw network
 * module inside it is what lets the rest of the product claim to run offline.
 *
 * Only *bare* specifiers are checked. A relative import of our own code — the CLI constructing a
 * provider from `../extraction/providers/...` — is not an SDK dependency, and matching it would
 * flag the one place that legitimately has to wire a provider up. The invariant that actually
 * matters, analyzer purity, is enforced separately by the PURE_DIRS check above, which forbids any
 * path containing "extract".
 */
const PROVIDER_IMPORTS = /^node:http|^node:https|^undici$|^node-fetch$|openai|anthropic|@aws-sdk/;
const PROVIDER_ALLOWED_DIR = 'extraction/';

/** True for our own modules, as opposed to third-party packages or node builtins. */
function isRelative(specifier: string): boolean {
  return specifier.startsWith('.') || specifier.startsWith('#') || specifier.startsWith('/');
}

describe('architecture boundaries', () => {
  for (const dir of PURE_DIRS) {
    it(`src/${dir} stays pure`, () => {
      const files = tsFilesUnder(join(SRC, dir));
      const violations: string[] = [];

      for (const file of files) {
        for (const spec of importsOf(file)) {
          for (const rule of FORBIDDEN) {
            if (rule.pattern.test(spec)) {
              violations.push(`${file.slice(SRC.length)} imports "${spec}": ${rule.why}`);
            }
          }
        }
      }

      expect(violations).toEqual([]);
    });
  }

  it('finds the IR source files it is meant to be guarding', () => {
    // Guards against the check silently passing because the glob broke.
    expect(tsFilesUnder(join(SRC, 'core/ir')).length).toBeGreaterThan(0);
  });

  it('confines network and model-provider imports to the extraction layer', () => {
    const violations: string[] = [];

    for (const file of tsFilesUnder(SRC)) {
      const relative = file.slice(SRC.length);
      if (relative.startsWith(PROVIDER_ALLOWED_DIR)) continue;

      for (const spec of importsOf(file)) {
        if (isRelative(spec)) continue; // our own code, not a provider SDK
        if (PROVIDER_IMPORTS.test(spec)) {
          violations.push(`${relative} imports "${spec}" outside src/extraction`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('would catch a provider SDK imported outside the extraction layer', () => {
    // The guard is only useful if it fires. Verified against bare specifiers, since those are the
    // form a real SDK dependency takes.
    for (const spec of ['openai', '@anthropic-ai/sdk', 'node:https', 'undici']) {
      expect(isRelative(spec)).toBe(false);
      expect(PROVIDER_IMPORTS.test(spec)).toBe(true);
    }
    // ...and does not fire on our own relative modules.
    expect(isRelative('../extraction/providers/openai-compatible.js')).toBe(true);
  });

  it('scans the whole source tree when checking provider imports', () => {
    // The same vacuous-pass guard as above, for the broader scan.
    expect(tsFilesUnder(SRC).length).toBeGreaterThan(5);
  });
});
