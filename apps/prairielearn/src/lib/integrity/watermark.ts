// v2 Persian-safe invisible alphabet (avoids ZWNJ \u200c and ZWJ \u200d which affect Persian/Arabic shaping)
const ZERO_BIT_V2 = '\u200b'; // Zero-Width Space
const ONE_BIT_V2 = '\u2060'; // Word Joiner
const MARKER_V2 = '\u2063'; // Invisible Separator

// Legacy v1 alphabet retained strictly for backwards-compatible decoding
const ZERO_BIT_V1 = '\u200b';
const ONE_BIT_V1 = '\u200c';
const MARKER_V1 = '\u200d';

const MAX_USER_ID_24BIT = 0xffffff; // 16,777,215

const FORBIDDEN_HTML_TAGS = new Set(['pre', 'code', 'script', 'style', 'textarea', 'svg', 'math']);

function computeNibbleChecksum(num: number): number {
  let acc = 0b1010;
  for (let shift = 0; shift < 24; shift += 4) {
    acc ^= (num >>> shift) & 0xf;
  }
  return acc & 0xf;
}

/**
 * Encodes a numeric user_id into a Persian-safe invisible watermark string
 * with a 24-bit payload and 4-bit checksum.
 */
export function encodeUserWatermark(userId: string): string {
  const num = Number.parseInt(userId, 10);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_USER_ID_24BIT) return '';
  const checksum = computeNibbleChecksum(num);
  const payload = num.toString(2).padStart(24, '0') + checksum.toString(2).padStart(4, '0');
  const encoded = [...payload].map((b) => (b === '1' ? ONE_BIT_V2 : ZERO_BIT_V2)).join('');
  return `${MARKER_V2}${encoded}${MARKER_V2}`;
}

/**
 * Base64-encodes a user watermark for clean transport in HTML data attributes.
 */
export function encodeUserWatermarkBase64(userId: string): string {
  const wm = encodeUserWatermark(userId);
  if (!wm) return '';
  return Buffer.from(wm, 'utf8').toString('base64');
}

/**
 * Extracts all validated encoded user_ids found inside a pasted text or code snippet.
 * Supports both v2 (checksummed, Persian-safe) and legacy v1 watermarks.
 */
export function decodeUserWatermarks(text: string): string[] {
  const found = new Set<string>();

  // Decode v2 watermarks (24-bit user_id + 4-bit checksum)
  const v2Regex = new RegExp(`${MARKER_V2}([${ZERO_BIT_V2}${ONE_BIT_V2}]{28})${MARKER_V2}`, 'g');
  let match: RegExpExecArray | null;
  while ((match = v2Regex.exec(text)) !== null) {
    const bits = [...match[1]].map((ch) => (ch === ONE_BIT_V2 ? '1' : '0')).join('');
    const num = Number.parseInt(bits.slice(0, 24), 2);
    const checksum = Number.parseInt(bits.slice(24, 28), 2);
    if (Number.isFinite(num) && num > 0 && computeNibbleChecksum(num) === checksum) {
      found.add(String(num));
    }
  }

  // Backwards-compatible v1 decoding
  const v1Regex = new RegExp(`${MARKER_V1}([${ZERO_BIT_V1}${ONE_BIT_V1}]{16,32})${MARKER_V1}`, 'g');
  while ((match = v1Regex.exec(text)) !== null) {
    const bits = [...match[1]].map((ch) => (ch === ONE_BIT_V1 ? '1' : '0')).join('');
    const num = Number.parseInt(bits, 2);
    if (Number.isFinite(num) && num > 0) {
      found.add(String(num));
    }
  }

  return [...found];
}

/**
 * Safely injects an invisible watermark into up to 3 prose paragraphs (`</p>` or `</li>`)
 * outside of `<pre>`, `<code>`, `<script>`, `<style>`, `<textarea>`, `<svg>`, and `<math>`.
 */
export function injectWatermarkIntoHtml(rawHtml: string, watermark: string): string {
  if (!rawHtml || !watermark) return rawHtml;

  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  const candidatePositions: number[] = [];
  let forbiddenDepth = 0;

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(rawHtml)) !== null) {
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (FORBIDDEN_HTML_TAGS.has(tagName) && !isSelfClosing) {
      if (isClosing) {
        forbiddenDepth = Math.max(0, forbiddenDepth - 1);
      } else {
        forbiddenDepth += 1;
      }
      continue;
    }

    if (forbiddenDepth === 0 && isClosing && (tagName === 'p' || tagName === 'li')) {
      candidatePositions.push(match.index);
    }
  }

  if (candidatePositions.length === 0) {
    return rawHtml;
  }

  // Pick up to 3 evenly distributed prose endings (first, middle, last)
  const chosenIndices = new Set<number>();
  if (candidatePositions.length <= 3) {
    for (const pos of candidatePositions) chosenIndices.add(pos);
  } else {
    chosenIndices.add(candidatePositions[0]);
    chosenIndices.add(candidatePositions[Math.floor(candidatePositions.length / 2)]);
    chosenIndices.add(candidatePositions[candidatePositions.length - 1]);
  }

  const sortedPositions = [...chosenIndices].sort((a, b) => a - b);
  let out = '';
  let lastIdx = 0;
  for (const pos of sortedPositions) {
    out += rawHtml.slice(lastIdx, pos) + watermark;
    lastIdx = pos;
  }
  out += rawHtml.slice(lastIdx);
  return out;
}

const PEP263_ENCODING_RE = /^#.*coding[:=]\s*[-\w.]+/;

/**
 * Safely embeds a watermark ONLY inside a Python `#` comment line so Python 3
 * syntax and AST parsing remain completely unaffected. Idempotent if already watermarked.
 */
export function injectWatermarkIntoPythonStarter(code: string, watermark: string): string {
  if (!watermark) return code;
  if (decodeUserWatermarks(code).length > 0) return code;

  const newline = code.includes('\r\n') ? '\r\n' : '\n';
  const lines = code.split(/\r\n|\n/);

  // Determine the first safe line index after any shebang (#!) or PEP-263 encoding comment
  let safeStart = 0;
  if (lines[0]?.startsWith('#!')) {
    safeStart = 1;
  }
  if (lines[safeStart] && PEP263_ENCODING_RE.test(lines[safeStart])) {
    safeStart += 1;
  } else if (safeStart === 0 && lines[1] && PEP263_ENCODING_RE.test(lines[1])) {
    safeStart = 2;
  }

  // If a regular comment already exists in the first few lines, append watermark at its end
  for (let i = safeStart; i < Math.min(lines.length, safeStart + 4); i += 1) {
    if (lines[i].trimStart().startsWith('#')) {
      lines[i] = `${lines[i]}${watermark}`;
      return lines.join(newline);
    }
  }

  // Otherwise insert a clean comment line right after any shebang/encoding header
  lines.splice(safeStart, 0, `# -*- solution -*-${watermark}`);
  return lines.join(newline);
}
