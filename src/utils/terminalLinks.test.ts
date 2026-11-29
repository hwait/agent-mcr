import { describe, expect, it } from 'vitest';
import { webLinks, webTarget } from './terminalLinks';

const urls = (text: string) => webLinks(text).map(l => l.url);

describe('web addresses in terminal text', () => {
  it('finds http and https addresses with their place in the text', () => {
    const text = 'see https://example.com/a?b=1#c and HTTP://localhost:1420/x';
    expect(webLinks(text)).toEqual([
      { start: 4, end: 31, url: 'https://example.com/a?b=1#c' },
      { start: 36, end: 59, url: 'HTTP://localhost:1420/x' },
    ]);
    expect(text.slice(4, 31)).toBe('https://example.com/a?b=1#c');
  });

  it('leaves the punctuation after an address out of it', () => {
    expect(urls('Open https://example.com/docs.')).toEqual(['https://example.com/docs']);
    expect(urls('(see https://example.com/a), then **https://example.com/b**:')).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(urls('[docs](https://example.com/c) "https://example.com/d" <https://example.com/e>')).toEqual(['https://example.com/c', 'https://example.com/d', 'https://example.com/e']);
    expect(urls('cut short: https://example.com/very/lo…')).toEqual(['https://example.com/very/lo']);
  });

  it('keeps a bracket the address opened itself', () => {
    expect(urls('https://en.wikipedia.org/wiki/Rust_(programming_language)')).toEqual(['https://en.wikipedia.org/wiki/Rust_(programming_language)']);
    expect(urls('(https://en.wikipedia.org/wiki/Rust_(programming_language))')).toEqual(['https://en.wikipedia.org/wiki/Rust_(programming_language)']);
  });

  it('ends an address at the frame an agent draws', () => {
    expect(urls('│ https://example.com/a│')).toEqual(['https://example.com/a']);
  });

  it('links no other scheme, no bare host and no address without a host', () => {
    expect(urls('file:///etc/passwd javascript:alert(1) ftp://example.com example.com mailto:a@example.com')).toEqual([]);
    expect(urls('https:// http://. xhttps://example.com')).toEqual([]);
  });
});

describe('what a web link opens', () => {
  it('opens a plain address as the parser reads it, without a question', () => {
    expect(webTarget('https://Example.com:8443/a?b=1')).toEqual({ href: 'https://example.com:8443/a?b=1', host: 'example.com:8443', why: null });
    expect(webTarget('http://localhost:1420')).toEqual({ href: 'http://localhost:1420/', host: 'localhost:1420', why: null });
  });

  it('is nothing for another scheme or for text that is no address', () => {
    expect(webTarget('file:///etc/passwd')).toBeNull();
    expect(webTarget('javascript:alert(1)')).toBeNull();
    expect(webTarget('not an address')).toBeNull();
  });

  it('asks first when the address names a user before the host', () => {
    const target = webTarget('https://github.com@evil.example/login')!;
    expect(target.host).toBe('evil.example');
    expect(target.why).toMatch(/names a user/);
  });

  it('asks first when the host is written outside ASCII, and shows it as the browser reads it', () => {
    // A Cyrillic "а" in place of the Latin one
    const target = webTarget('https://exаmple.com/')!;
    expect(target.host).toMatch(/^xn--/);
    expect(target.why).toMatch(/outside ASCII/);
  });

  it('asks first when a hyperlink shows other text than its address', () => {
    expect(webTarget('https://example.com/a', 'https://example.com/a')!.why).toBeNull();
    expect(webTarget('https://example.com/a', ' https://example.com/a ')!.why).toBeNull();
    expect(webTarget('https://evil.example/', 'https://example.com')!.why).toMatch(/other text/);
    expect(webTarget('https://example.com/a', 'the docs')!.why).toMatch(/other text/);
  });
});
