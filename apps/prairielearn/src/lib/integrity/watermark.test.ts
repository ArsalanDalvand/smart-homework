import { assert, describe, it } from 'vitest';

import {
  decodeUserWatermarks,
  encodeUserWatermark,
  encodeUserWatermarkBase64,
  injectWatermarkIntoHtml,
  injectWatermarkIntoPythonStarter,
} from './watermark.js';

describe('watermark', () => {
  it('encodes and decodes v2 Persian-safe watermarks round-trip', () => {
    for (const id of ['1', '42', '123456', '16777215']) {
      const wm = encodeUserWatermark(id);
      assert.isNotEmpty(wm);
      // Must not contain Persian ZWNJ (\u200c) or ZWJ (\u200d)
      assert.notInclude(wm, '\u200c');
      assert.notInclude(wm, '\u200d');
      assert.deepEqual(decodeUserWatermarks(`متن سوال برنامه‌نویسی می‌شود.${wm}`), [id]);
    }
  });

  it('rejects corrupted v2 watermarks via checksum', () => {
    const wm = encodeUserWatermark('9876');
    // Flip one bit inside the payload
    const flipped = wm.slice(0, 5) + (wm[5] === '\u200b' ? '\u2060' : '\u200b') + wm.slice(6);
    assert.deepEqual(decodeUserWatermarks(flipped), []);
  });

  it('does not false-positive on normal Persian text with ZWNJ', () => {
    const persian = 'برنامه‌ای بنویسید که عدد صحیحی می‌گیرد و خروجی را چاپ می‌کند.';
    assert.deepEqual(decodeUserWatermarks(persian), []);
  });

  it('remains backwards-compatible with legacy v1 watermarks', () => {
    const bits = (555).toString(2).padStart(20, '0');
    const legacy = `\u200d${[...bits].map((b) => (b === '1' ? '\u200c' : '\u200b')).join('')}\u200d`;
    assert.deepEqual(decodeUserWatermarks(`hello ${legacy} world`), ['555']);
  });

  it('encodes base64 cleanly', () => {
    const b64 = encodeUserWatermarkBase64('777');
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    assert.deepEqual(decodeUserWatermarks(decoded), ['777']);
  });

  it('injects watermark into prose paragraphs without touching pre/code/script blocks', () => {
    const wm = encodeUserWatermark('321');
    const html = [
      '<p>پاراگراف اول سوال</p>',
      '<pre><code>print("hello")</code></pre>',
      '<script>const x = "<p>not prose</p>";</script>',
      '<ul><li>مورد اول</li><li>مورد دوم</li></ul>',
      '<p>پاراگراف پایانی</p>',
    ].join('');

    const out = injectWatermarkIntoHtml(html, wm);
    assert.deepEqual(decodeUserWatermarks(out), ['321']);
    assert.include(out, '<pre><code>print("hello")</code></pre>');
    assert.include(out, '<script>const x = "<p>not prose</p>";</script>');
  });

  it('injects watermark safely into Python starter comments and is idempotent', () => {
    const wm = encodeUserWatermark('888');

    const withComment = '# کد خود را اینجا بنویسید\nx = int(input())\n';
    const out1 = injectWatermarkIntoPythonStarter(withComment, wm);
    assert.deepEqual(decodeUserWatermarks(out1), ['888']);
    assert.equal(injectWatermarkIntoPythonStarter(out1, wm), out1);

    const withShebang = '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nprint(1)\n';
    const out2 = injectWatermarkIntoPythonStarter(withShebang, wm);
    assert.isTrue(out2.startsWith('#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n# '));
    assert.deepEqual(decodeUserWatermarks(out2), ['888']);
  });
});
