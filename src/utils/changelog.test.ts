import { describe, expect, it } from 'vitest';
import { between, compareVersions, history, parseChangelog } from './changelog';
import pkg from '../../package.json';

const TEXT = `# Changelog

## Agent MCR 0.3.2 (2026-12-09)

### Sessions

- two

## Agent MCR 0.3.1 (2026-12-09)

- one

## Agent MCR 0.1.0

- first
`;

describe('changelog', () => {
  it('splits the file into releases, newest first', () => {
    const r = parseChangelog(TEXT);
    expect(r.map(x => [x.version, x.date])).toEqual([['0.3.2', '2026-12-09'], ['0.3.1', '2026-12-09'], ['0.1.0', '']]);
    expect(r[0].body).toBe('### Sessions\n\n- two');
    expect(r[2].body).toBe('- first');
  });

  it('compares versions by number, not by text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.3', '0.3.0')).toBe(0);
    expect(compareVersions('0.3.1', '0.3.2')).toBeLessThan(0);
  });

  it('gives what came after one version up to another', () => {
    const r = parseChangelog(TEXT);
    expect(between(r, '0.1.0', '0.3.2').map(x => x.version)).toEqual(['0.3.2', '0.3.1']);
    expect(between(r, '0.3.1', '0.3.1')).toEqual([]);
    expect(between(r, '0.3.2', '0.3.1')).toEqual([]);
  });

  it('has a section for the version this build says it is', () => {
    // A release cannot go out without its entry (scripts/release-version.sh sets the version)
    expect(history.map(r => r.version)).toContain(pkg.version);
    expect(history[0].version).toBe(pkg.version);
  });
});
