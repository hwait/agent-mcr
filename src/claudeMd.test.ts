import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Claude Code loads the whole CLAUDE.md into every session in this folder.
// It had grown to 195 KB (about 45k tokens a session) because every pull
// request added its design there (MCR-268). Design detail goes into the
// module's section of docs/ARCHITECTURE.md; this keeps CLAUDE.md small.
const LIMIT = 8192;

// The size with line endings as LF: a Windows checkout has CRLF (one byte more
// per line), and the limit must not depend on the platform that checks out.
const lfBytes = (text: string) => Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf8');

describe('CLAUDE.md', () => {
  const read = (path: string) => readFileSync(`${process.cwd()}/${path}`);

  it(`stays at or under ${LIMIT} bytes`, () => {
    const size = lfBytes(read('CLAUDE.md').toString('utf8'));
    expect(size, `CLAUDE.md is ${size} bytes: move design detail to docs/ARCHITECTURE.md`).toBeLessThanOrEqual(LIMIT);
  });

  it('measures a CRLF copy the same as the LF file', () => {
    const lf = read('CLAUDE.md').toString('utf8').replace(/\r\n/g, '\n');
    const crlf = lf.replace(/\n/g, '\r\n');
    expect(Buffer.byteLength(crlf, 'utf8')).toBeGreaterThan(Buffer.byteLength(lf, 'utf8'));
    expect(lfBytes(crlf)).toBe(lfBytes(lf));
    expect(lfBytes(lf)).toBe(Buffer.byteLength(lf, 'utf8'));
  });

  it('points at docs/ARCHITECTURE.md, which exists', () => {
    expect(read('CLAUDE.md').toString('utf8')).toContain('docs/ARCHITECTURE.md');
    expect(read('docs/ARCHITECTURE.md').byteLength).toBeGreaterThan(0);
  });
});
