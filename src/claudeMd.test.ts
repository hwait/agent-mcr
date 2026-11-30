import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Claude Code loads the whole CLAUDE.md into every session in this folder.
// It had grown to 195 KB (about 45k tokens a session) because every pull
// request added its design there (MCR-268). Design detail goes into the
// module's section of docs/ARCHITECTURE.md; this keeps CLAUDE.md small.
const LIMIT = 8192;

describe('CLAUDE.md', () => {
  const read = (path: string) => readFileSync(`${process.cwd()}/${path}`);

  it(`stays at or under ${LIMIT} bytes`, () => {
    const size = read('CLAUDE.md').byteLength;
    expect(size, `CLAUDE.md is ${size} bytes: move design detail to docs/ARCHITECTURE.md`).toBeLessThanOrEqual(LIMIT);
  });

  it('points at docs/ARCHITECTURE.md, which exists', () => {
    expect(read('CLAUDE.md').toString('utf8')).toContain('docs/ARCHITECTURE.md');
    expect(read('docs/ARCHITECTURE.md').byteLength).toBeGreaterThan(0);
  });
});
