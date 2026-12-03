// Artiphon preset (.artipreset) text: a strict reader and a byte-exact writer of the XML that Artiphon
// Connect writes (JUCE XmlElement::writeTo). Pure functions: no DOM, no Node APIs.
//
// Writer rules (byte-exact on all 6 Connect-made presets on this PC):
//  - Header '<?xml version="1.0" encoding="UTF-8"?>' CRLF CRLF. Every element on its own CRLF line,
//    2 spaces of indent per level, the closing tag on its own line at the element's indent, an empty
//    element ends with '/>' (no space before it), and the file ends with CRLF. ASCII, no BOM.
//  - Attribute wrap: lineLen starts at 0 for each element; before each attribute, when lineLen > 60,
//    write CRLF plus (indent + tag.length + 1) spaces and reset lineLen. Only the ' name="value"'
//    pieces count (not the indent or the tag): INCEPTION keeps readOnly on a line at lineLen 58.
//  - Escapes follow JUCE isLegalXmlChar: & " < > become entities, every other illegal character
//    (CR, LF, anything >= 128, and a few others) becomes &#N; in decimal. The apostrophe stays.
// The reader takes elements and attributes only (presets have no text, comments or CDATA) and throws
// on anything else, including anything after the root element except one final CRLF.

const ENT = Object.freeze({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' });
const NAME = /[A-Za-z_:][A-Za-z0-9_:.-]*/y;
const ENTITY = /&(?:#x([0-9A-Fa-f]{1,6})|#([0-9]{1,7})|(amp|quot|apos|lt|gt));/y;
const MAX_DEPTH = 64;
const bad = (msg, at = null) => new Error(`not a preset XML file: ${msg}${at == null ? '' : ` (at character ${at})`}`);
const isWs = c => c === ' ' || c === '\t' || c === '\r' || c === '\n';

function decode(raw, at) {
  if (!raw.includes('&')) return raw;
  let out = '', k = 0;
  for (;;) {
    const j = raw.indexOf('&', k);
    if (j < 0) return out + raw.slice(k);
    ENTITY.lastIndex = j;
    const m = ENTITY.exec(raw);
    if (!m) throw bad('a bare & or an unknown entity in an attribute value', at + j);
    let ch;
    if (m[3]) ch = ENT[m[3]];
    else {
      const cp = m[1] ? parseInt(m[1], 16) : parseInt(m[2], 10);
      if (cp < 1 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw bad(`the character reference ${m[0]} is not allowed`, at + j);
      ch = String.fromCodePoint(cp);
    }
    out += raw.slice(k, j) + ch;
    k = j + m[0].length;
  }
}

/**
 * Parse preset XML into { tag, attrs: [[name, value]...], children: [...] } (attribute order kept,
 * values decoded). An optional XML declaration at the very start is skipped; the writer always
 * writes its own. Throws on text content, comments, CDATA, a mismatched or missing closing tag,
 * a duplicate attribute, and on anything after the root element except one final CRLF.
 */
export function parseXml(text) {
  if (typeof text !== 'string') throw bad('the preset is not text');
  const n = text.length;
  let i = 0;
  const ws = () => { while (i < n && isWs(text[i])) i++; };
  const name = what => {
    NAME.lastIndex = i;
    const m = NAME.exec(text);
    if (!m) throw bad(`expected ${what}`, i);
    i += m[0].length;
    return m[0];
  };
  if (text.startsWith('<?xml')) {
    const e = text.indexOf('?>');
    if (e < 0) throw bad('the XML declaration is not closed');
    i = e + 2;
  }
  function el(depth) {
    if (depth > MAX_DEPTH) throw bad('elements are nested too deeply', i);
    ws();
    if (text[i] !== '<') throw bad('expected <', i);
    i++;
    const node = { tag: name('a tag name'), attrs: [], children: [] };
    for (;;) {
      const before = i;
      ws();
      if (text.startsWith('/>', i)) { i += 2; return node; }
      if (text[i] === '>') { i++; break; }
      if (i >= n) throw bad(`<${node.tag} is not closed`);
      if (i === before) throw bad('expected a space before an attribute', i);
      const an = name('an attribute name');
      ws();
      if (text[i] !== '=') throw bad('expected =', i);
      i++;
      ws();
      const q = text[i];
      if (q !== '"' && q !== "'") throw bad('expected a quoted attribute value', i);
      const e = text.indexOf(q, i + 1);
      if (e < 0) throw bad('an attribute value is not closed', i);
      const raw = text.slice(i + 1, e);
      if (raw.includes('<')) throw bad('< inside an attribute value', i);
      if (node.attrs.some(a => a[0] === an)) throw bad(`the attribute ${an} appears twice on <${node.tag}>`, i);
      node.attrs.push([an, decode(raw, i + 1)]);
      i = e + 1;
    }
    for (;;) {
      ws();
      if (i >= n) throw bad(`<${node.tag}> is not closed`);
      if (text.startsWith('</', i)) {
        i += 2;
        const close = name('a closing tag name');
        if (close !== node.tag) throw bad(`</${close}> closes <${node.tag}>`, i);
        ws();
        if (text[i] !== '>') throw bad('expected >', i);
        i++;
        return node;
      }
      if (text[i] !== '<') throw bad('text content is not allowed in a preset', i);
      if (text.startsWith('<!', i) || text.startsWith('<?', i)) throw bad('comments, CDATA and processing instructions are not allowed in a preset', i);
      node.children.push(el(depth + 1));
    }
  }
  const root = el(0);
  const rest = text.slice(i);
  if (rest !== '' && rest !== '\r\n') throw bad('there is more after the root element', i);
  return root;
}

// JUCE isLegalXmlChar as a bit table over 0..127 (bit c & 7 of byte c >> 3).
const LEGAL = [0, 0, 0, 0, 187, 255, 255, 175, 255, 255, 255, 191, 254, 255, 255, 127];
function escAttr(v) {
  let o = '';
  for (const ch of v) {
    const c = ch.codePointAt(0);
    if (c < 128 && (LEGAL[c >> 3] & (1 << (c & 7)))) o += ch;
    else o += ch === '&' ? '&amp;' : ch === '"' ? '&quot;' : ch === '>' ? '&gt;' : ch === '<' ? '&lt;' : `&#${c};`;
  }
  return o;
}

function writeEl(e, indent) {
  let out = ' '.repeat(indent) + '<' + e.tag, lineLen = 0;
  const attIndent = indent + e.tag.length + 1;
  for (const [n, v] of e.attrs) {
    if (lineLen > 60) { out += '\r\n' + ' '.repeat(attIndent); lineLen = 0; }
    const piece = ` ${n}="${escAttr(String(v))}"`;
    out += piece;
    lineLen += piece.length;                                   // ASCII after escaping, so length = bytes
  }
  if (!e.children.length) return out + '/>';
  out += '>';
  for (const c of e.children) out += '\r\n' + writeEl(c, indent + 2);
  return out + '\r\n' + ' '.repeat(indent) + '</' + e.tag + '>';
}

/** The text JUCE's XmlElement::writeTo gives for this tree (default options, as Connect saves presets). */
export function writeXml(root) {
  return '<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n' + writeEl(root, 0) + '\r\n';
}

/** Preset text -> bytes. Presets are plain ASCII: refuses anything above 0x7E and control characters other than CR and LF. */
export function presetTextToBytes(text) {
  const s = String(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0x7e || (c < 0x20 && c !== 13 && c !== 10)) throw new Error(`refused: the preset text has a character that is not plain ASCII (code ${c} at ${i})`);
    out[i] = c;
  }
  return out;
}

/** Preset bytes -> text, one character per byte (latin1), so nothing is lost or merged. */
export function presetBytesToText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
