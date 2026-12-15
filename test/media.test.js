import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMediaUrl } from '../lib/media.js';

test('accepts direct video files', () => {
  const r = parseMediaUrl('https://cdn.example.com/clips/nebula.mp4');
  assert.equal(r.kind, 'file');
  assert.equal(r.url, 'https://cdn.example.com/clips/nebula.mp4');
});

test('accepts common YouTube link shapes', () => {
  for (const link of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=10',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
  ]) {
    const r = parseMediaUrl(link);
    assert.ok(r, `expected ${link} to parse`);
    assert.equal(r.kind, 'youtube');
    assert.ok(r.url.startsWith('https://www.youtube.com/embed/dQw4w9WgXcQ?'), `unexpected embed url ${r.url}`);
  }
});

test('rejects arbitrary pages, bad protocols and malformed input', () => {
  assert.equal(parseMediaUrl('javascript:alert(1)'), null);
  assert.equal(parseMediaUrl('https://evil.example.com/page'), null);
  assert.equal(parseMediaUrl('https://evil.example.com/video.mp4?x=<script>'), null);
  assert.equal(parseMediaUrl('https://youtube.com/redirect?q=evil'), null);
  assert.equal(parseMediaUrl(''), null);
  assert.equal(parseMediaUrl('not a url'), null);
});
