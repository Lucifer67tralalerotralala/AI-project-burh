// Studio Desk web access for the agent: search, read and download from the open internet.
// No API keys, no paid services: searching and reading use a hidden Chromium window (the same engine that powers Chrome),
// so JavaScript-heavy pages work. Nothing here is shown in the chat; the renderer hides these tools.
const { BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const ACCEPT_LANG = 'en-US,en;q=0.9';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };

// ---------------------------------------------------------------- concurrency (at most 3 hidden browser windows at once)
let running = 0; const waiters = [];
async function acquire() { while (running >= 3) await new Promise((r) => waiters.push(r)); running++; }
function release() { running--; const w = waiters.shift(); if (w) w(); }

// ---------------------------------------------------------------- helpers
function normalizeUrl(input) {
  let u = String(input || '').trim();
  if (!u) throw new Error('url is empty.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  let parsed; try { parsed = new URL(u); } catch { throw new Error(`"${input}" is not a valid URL.`); }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http:// and https:// URLs can be opened.');
  return parsed.href;
}
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return u; } };

// Node-side request with one timeout covering headers AND body. Returns {res, done}; call done() when finished with the body.
async function request(url, { signal, timeout = 20000, headers = {} } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const onAbort = () => ctl.abort();
  if (signal) { if (signal.aborted) { clearTimeout(timer); throw abortError(); } signal.addEventListener('abort', onAbort, { once: true }); }
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
  try {
    const res = await fetch(url, {
      redirect: 'follow', signal: ctl.signal,
      headers: { 'user-agent': UA, 'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.8,*/*;q=0.7', 'accept-language': ACCEPT_LANG, ...headers },
    });
    return { res, done };
  } catch (e) {
    done();
    if (signal?.aborted) throw abortError();
    if (e.name === 'AbortError') throw new Error(`Timed out after ${Math.round(timeout / 1000)}s waiting for ${hostOf(url)}.`);
    const code = e.cause?.code || '';
    const err = new Error(`Could not reach ${hostOf(url)}${code ? ` (${code})` : e.message ? ` (${e.message})` : ''}.`);
    err.code = code; throw err;
  }
}
async function readBody(res, maxBytes) {
  const chunks = []; let size = 0, truncated = false;
  const reader = res.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) { chunks.push(value.subarray(0, value.length - (size - maxBytes))); truncated = true; try { await reader.cancel(); } catch { /* ignore */ } break; }
    chunks.push(value);
  }
  return { buffer: Buffer.concat(chunks), truncated };
}
function decodeText(buffer, contentType) {
  let label = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!label) { const head = buffer.subarray(0, 4096).toString('latin1'); label = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]; }
  try { return new TextDecoder(label || 'utf-8').decode(buffer); } catch { return buffer.toString('utf8'); }
}

// ---------------------------------------------------------------- HTML -> text, used only when the hidden browser is unavailable
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', euro: '€', pound: '£', trade: '™' };
const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
  return ENTITIES[e.toLowerCase()] ?? m;
});
function htmlToTextBasic(html, baseUrl) {
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim());
  let h = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template|svg|head|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  h = h.replace(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (m, d, s, inner) => {
    const href = d ?? s ?? ''; const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    let abs = ''; try { abs = new URL(decodeEntities(href), baseUrl).href; } catch { /* ignore */ }
    return text && /^https?:/.test(abs) ? ` [${text}](${abs}) ` : ` ${text} `;
  });
  h = h.replace(/<h([1-6])\b[^>]*>/gi, (m, n) => `\n\n${'#'.repeat(Number(n))} `).replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|h[1-6]|ul|ol|table|blockquote|pre|header|footer|main)>/gi, '\n\n').replace(/<(p|div|section|article|tr|table|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(h).replace(/[ \t\f\r\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text };
}

// ---------------------------------------------------------------- PDF text (best effort, pure Node)
function ascii85(buf) {
  const s = buf.toString('latin1').replace(/\s+/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  const out = []; let group = [];
  for (const ch of s) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33; if (c < 0 || c > 84) continue;
    group.push(c);
    if (group.length === 5) { let v = 0; for (const g of group) v = v * 85 + g; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); group = []; }
  }
  if (group.length > 1) { const n = group.length; while (group.length < 5) group.push(84); let v = 0; for (const g of group) v = v * 85 + g; const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...b.slice(0, n - 1)); }
  return Buffer.from(out);
}
function pdfContentText(t) {
  const n = t.length; let i = 0, out = '', inArr = false, nums = [], lastY = null;
  const nl = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const sp = () => { if (out && !/[\s]$/.test(out)) out += ' '; };
  while (i < n) {
    const c = t[i];
    if (c === '(') {
      let depth = 1, j = i + 1, buf = '';
      while (j < n) {
        const ch = t[j];
        if (ch === '\\') {
          const d = t[j + 1];
          if (d === 'n') buf += '\n'; else if (d === 'r') buf += '\r'; else if (d === 't') buf += '\t';
          else if (d >= '0' && d <= '7') { let o = d, k = 2; while (k <= 3 && t[j + k] >= '0' && t[j + k] <= '7') { o += t[j + k]; k++; } buf += String.fromCharCode(parseInt(o, 8) & 255); j += k; continue; }
          else if (d !== '\n' && d !== '\r' && d !== 'b' && d !== 'f') buf += d;
          j += 2; continue;
        }
        if (ch === '(') depth++; else if (ch === ')') { depth--; if (depth === 0) break; }
        buf += ch; j++;
      }
      out += buf; i = j + 1; continue;
    }
    if (c === '<' && t[i + 1] !== '<') { // hex string: usable only when it is plain 1-byte text
      const e = t.indexOf('>', i); if (e < 0) break;
      const hex = t.slice(i + 1, e).replace(/\s+/g, ''); i = e + 1;
      if (hex.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(hex)) { let s = ''; for (let k = 0; k < hex.length; k += 2) s += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16)); if (/^[\x20-\x7e\xa0-\xff]*$/.test(s) && !/\x00/.test(s)) out += s; }
      continue;
    }
    if (c === '[') { inArr = true; i++; continue; }
    if (c === ']') { inArr = false; i++; continue; }
    const num = /^-?\d*\.?\d+/.exec(t.slice(i, i + 24));
    if (num && (i === 0 || /[\s\[\]\)>]/.test(t[i - 1]))) { const v = parseFloat(num[0]); if (inArr) { if (v < -250) sp(); } else { nums.push(v); if (nums.length > 8) nums.shift(); } i += num[0].length; continue; }
    const op = /^[A-Za-z*'"]+/.exec(t.slice(i, i + 8));
    if (op) {
      const o = op[0];
      if (o === 'Td' || o === 'TD') { const ty = nums[nums.length - 1]; if (Math.abs(ty || 0) > 0.1) nl(); else sp(); }
      else if (o === 'Tm') { const y = nums[nums.length - 1]; if (lastY === null || Math.abs(y - lastY) > 0.5) nl(); else sp(); lastY = y; }
      else if (o === 'T*' || o === "'" || o === '"') nl();
      else if (o === 'ET') nl();
      if (!['Tj', 'TJ'].includes(o)) nums = [];
      i += o.length; continue;
    }
    i++;
  }
  return out;
}
function pdfToText(buf) {
  const s = buf.toString('latin1'); const pages = []; let pos = 0, guard = 0;
  while (guard++ < 20000) {
    const i = s.indexOf('stream', pos); if (i < 0) break;
    if (s.slice(i - 3, i) === 'end') { pos = i + 6; continue; }
    const after = s[i + 6] === '\r' ? (s[i + 7] === '\n' ? i + 8 : i + 7) : s[i + 6] === '\n' ? i + 7 : -1;
    if (after < 0) { pos = i + 6; continue; }
    const end = s.indexOf('endstream', after); if (end < 0) break;
    const dict = s.slice(Math.max(0, s.lastIndexOf('<<', i)), i);
    pos = end + 9;
    if (/Subtype\s*\/(Image|Form)|\/(DCT|JPX|CCITT|JBIG2|LZW|RunLength)Decode/.test(dict)) continue;
    let data = buf.subarray(after, end);
    try {
      if (/ASCII85Decode/.test(dict)) data = ascii85(data);
      if (/FlateDecode/.test(dict)) { try { data = zlib.inflateSync(data); } catch { data = zlib.inflateSync(data.subarray(0, Math.max(0, data.length - 1))); } }
    } catch { continue; }
    const t = data.toString('latin1');
    if (t.includes('BT') && t.includes('ET') && /T[jJ]/.test(t)) {
      const blocks = []; const re = /BT([\s\S]*?)ET/g; let m; while ((m = re.exec(t))) blocks.push(pdfContentText(m[1]));
      const txt = blocks.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); if (txt) pages.push(txt);
    }
  }
  const text = pages.join('\n\n--- page break ---\n\n').trim();
  const good = (text.match(/[A-Za-z0-9\s.,;:'"()\-%$@/]/g) || []).length;
  if (text.length < 40 || good / text.length < 0.8) return '';
  return text;
}

// ---------------------------------------------------------------- hidden browser
let sessionReady = false;
function webSession() {
  const ses = session.fromPartition('studiodesk-web'); // in-memory: nothing is written to disk and it never shares cookies with the app
  if (!sessionReady) {
    sessionReady = true;
    ses.setUserAgent(UA, ACCEPT_LANG);
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.on('will-download', (e) => e.preventDefault());
  }
  return ses;
}
async function settle(wc, maxMs) {
  const t0 = Date.now(); let last = -1, stable = 0;
  try { await wc.executeJavaScript('window.scrollTo(0, document.body ? document.body.scrollHeight : 0)'); } catch { /* ignore */ }
  while (Date.now() - t0 < maxMs) {
    await sleep(350);
    let v; try { v = await wc.executeJavaScript('(document.body ? document.body.innerText.length : 0) + "|" + document.readyState'); } catch { break; }
    const len = parseInt(String(v), 10);
    if (len === last && /complete/.test(String(v))) { if (++stable >= 2) break; } else { stable = 0; last = len; }
  }
  try { await wc.executeJavaScript('window.scrollTo(0, 0)'); } catch { /* ignore */ }
}
// Opens url in an invisible window, runs fn({wc}), always cleans up.
async function withPage(url, fn, { timeout = 30000, signal } = {}) {
  await acquire();
  let win, timer; const onAbort = () => { try { win?.destroy(); } catch { /* ignore */ } };
  try {
    if (signal?.aborted) throw abortError();
    win = new BrowserWindow({
      show: false, width: 1366, height: 900, skipTaskbar: true, focusable: false,
      webPreferences: { session: webSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, images: false, spellcheck: false, webSecurity: true },
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    const wc = win.webContents;
    wc.setUserAgent(UA); wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.on('dom-ready', () => { wc.executeJavaScript('window.alert=function(){};window.confirm=function(){return false};window.prompt=function(){return null};').catch(() => {}); });
    const loaded = new Promise((resolve, reject) => {
      wc.once('did-finish-load', () => resolve('loaded'));
      wc.on('did-fail-load', (_e, code, desc, _u, isMain) => { if (isMain && code !== -3) reject(new Error(`The page could not be loaded (${desc}).`)); });
    });
    loaded.catch(() => {});
    wc.loadURL(url).catch(() => {});
    const outcome = await Promise.race([loaded, new Promise((r) => { timer = setTimeout(() => r('timeout'), timeout); })]);
    if (outcome === 'timeout' && !/^https?:/.test(wc.getURL())) throw new Error(`Timed out after ${Math.round(timeout / 1000)}s loading ${hostOf(url)}.`);
    return await fn({ wc });
  } catch (e) {
    if (signal?.aborted) throw abortError();
    throw e;
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
    try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
    release();
  }
}
const runIn = (wc, fn, arg) => wc.executeJavaScript(`(${fn.toString()})(${JSON.stringify(arg ?? null)})`);

// ---- runs INSIDE the page: turns the rendered DOM into clean markdown-like text (headings, lists, tables, links, code) ----
function extractInPage(opts) {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'LINK', 'META', 'DIALOG', 'SELECT', 'TEXTAREA', 'INPUT', 'AUDIO', 'VIDEO', 'MAP']);
  const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'FIGURE', 'FIGCAPTION', 'FORM', 'FIELDSET', 'DETAILS', 'SUMMARY', 'ADDRESS', 'DL', 'DT', 'DD', 'BODY', 'HTML', 'CENTER', 'TR', 'TBODY', 'THEAD', 'TFOOT', 'CAPTION']);
  const BOILER = 'nav,[role=navigation],footer,[role=contentinfo],[aria-label*="cookie" i],[id*="cookie" i],[class*="cookie-banner" i],[class*="cookie-consent" i],[id*="consent-banner" i]';
  const hidden = (el) => { if (el.hidden) return true; try { const cs = getComputedStyle(el); return cs.display === 'none' || cs.visibility === 'hidden'; } catch (e) { return false; } };
  function makeConv(skipBoiler) {
    const parts = []; let nls = 2, sp = true;
    const block = (k) => { if (nls < k) { parts.push('\n'.repeat(k - nls)); nls = k; } sp = true; };
    const inline = (s) => { s = s.replace(/[ \t\r\n\f\u00a0\u200b]+/g, ' '); if (sp && s[0] === ' ') s = s.slice(1); if (!s) return; parts.push(s); nls = 0; sp = s[s.length - 1] === ' '; };
    const raw = (s) => { if (!s) return; parts.push(s); const m = /\n*$/.exec(s)[0].length; nls = m === s.length ? nls + m : m; sp = /\s$/.test(s); };
    function visit(n, st) {
      if (n.nodeType === 3) { if (st.pre) raw(n.nodeValue); else inline(n.nodeValue); return; }
      if (n.nodeType !== 1) return;
      const T = n.tagName.toUpperCase();
      if (SKIP.has(T) || hidden(n)) return;
      if (skipBoiler && n.matches && n.matches(BOILER)) return;
      if (n.shadowRoot) { walk(n.shadowRoot, st); return; }
      if (T === 'SLOT') { const as = n.assignedNodes({ flatten: true }); (as.length ? as : Array.from(n.childNodes)).forEach((x) => visit(x, st)); return; }
      if (/^H[1-6]$/.test(T)) { block(2); raw('#'.repeat(Number(T[1])) + ' '); walk(n, st); block(2); return; }
      if (T === 'BR') { parts.push('\n'); nls = Math.min(nls + 1, 2); sp = true; return; }
      if (T === 'HR') { block(2); raw('---'); block(2); return; }
      if (T === 'IMG') { const alt = (n.getAttribute('alt') || '').trim(); if (alt.length >= 4) inline('[Image: ' + alt + ']'); return; }
      if (T === 'A') {
        const href = n.href, attr = n.getAttribute('href') || '', start = parts.length;
        walk(n, st);
        if (href && /^https?:/i.test(href) && attr[0] !== '#') {
          const endedBlock = nls > 0; const t = parts.slice(start).join('').replace(/\s+/g, ' ').trim();
          if (t) { parts.length = start; parts.push(t.length > 200 ? t + ' [link](' + href + ')' : '[' + t + '](' + href + ')'); nls = 0; sp = false; if (endedBlock) block(1); }
        }
        return;
      }
      if (T === 'PRE') { block(2); raw('```\n' + (n.textContent || '').replace(/\n+$/, '') + '\n```'); block(2); return; }
      if (T === 'CODE') { const t = (n.textContent || '').replace(/\s+/g, ' ').trim(); if (t) inline('`' + t + '`'); return; }
      if (T === 'UL' || T === 'OL') { block(1); walk(n, { ...st, depth: (st.depth || 0) + 1, list: { ordered: T === 'OL', i: 0 } }); block(st.depth ? 1 : 2); return; }
      if (T === 'LI') { block(1); const l = st.list; if (l) l.i++; raw('  '.repeat(Math.max(0, (st.depth || 1) - 1)) + (l && l.ordered ? l.i + '. ' : '- ')); walk(n, st); block(1); return; }
      if (T === 'BLOCKQUOTE') { const c = makeConv(skipBoiler); c.walk(n, { pre: false, depth: 0 }); const q = c.result().split('\n').map((l) => '> ' + l).join('\n'); block(2); raw(q); block(2); return; }
      if (T === 'TABLE') {
        const rows = Array.from(n.rows || []);
        const layout = n.querySelector('table') || /presentation|none/.test(n.getAttribute('role') || '') || !rows.length || rows.every((r) => r.cells.length <= 1);
        if (layout) { block(1); walk(n, st); block(1); return; }
        const cellText = (cell) => { const c = makeConv(false); c.walk(cell, { pre: false, depth: 0 }); return c.result().replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim(); };
        const grid = rows.slice(0, 250).map((r) => Array.from(r.cells).slice(0, 30).map(cellText));
        const cols = Math.max(...grid.map((r) => r.length));
        const line = (r) => '| ' + Array.from({ length: cols }, (_, k) => r[k] || '').join(' | ') + ' |';
        block(2); if (n.caption) { inline(n.caption.textContent.trim()); block(2); }
        raw(line(grid[0]) + '\n| ' + Array.from({ length: cols }, () => '---').join(' | ') + ' |\n' + grid.slice(1).map(line).join('\n')); block(2); return;
      }
      if (T === 'TD' || T === 'TH') { walk(n, st); inline(' '); return; }
      if (BLOCK.has(T)) { const k = T === 'P' ? 2 : 1; block(k); walk(n, st); block(k); return; }
      walk(n, st);
    }
    function walk(el, st) { for (let n = el.firstChild; n; n = n.nextSibling) visit(n, st); }
    return { walk, result: () => parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^#{1,6}[ \t]*$/gm, '').trim() };
  }
  document.querySelectorAll('details').forEach((d) => { d.open = true; });
  let root = document.body || document.documentElement, auto = false;
  if (!opts.full) {
    const bodyLen = (document.body ? document.body.innerText : '').length; let best = null, bl = 0;
    document.querySelectorAll('article,main,[role=main]').forEach((c) => { const l = (c.innerText || '').length; if (l > bl) { best = c; bl = l; } });
    if (best && bl >= Math.max(400, bodyLen * 0.4)) root = best; else auto = true;
  }
  const conv = makeConv(auto);
  conv.walk(root, { pre: false, depth: 0 });
  const meta = (sel) => { const m = document.querySelector(sel); return m ? (m.content || '').trim() : ''; };
  let ld = ''; document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => { if (ld.length < 6000) ld += (s.textContent || '').trim().replace(/\s+/g, ' ') + '\n'; });
  return {
    title: (document.title || meta('meta[property="og:title"]')).trim(), url: location.href,
    description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    lang: document.documentElement.lang || '', published: meta('meta[property="article:published_time"]') || meta('meta[name="date"]'),
    text: conv.result(), jsonld: ld.slice(0, 6000),
  };
}

// ---- runs INSIDE a search results page ----
function extractSearchInPage(engine) {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const abs = (h) => { try { return new URL(h, location.href).href; } catch (e) { return ''; } };
  const out = [], seen = new Set();
  const unwrap = (u) => {
    try {
      const x = new URL(u, location.href);
      if (/(^|\.)duckduckgo\.com$/.test(x.hostname) && x.pathname.indexOf('/l/') === 0) { const t = x.searchParams.get('uddg'); if (t) return t; }
      if (/(^|\.)bing\.com$/.test(x.hostname) && x.pathname.indexOf('/ck/') === 0) {
        let v = x.searchParams.get('u');
        if (v && v.indexOf('a1') === 0) { v = v.slice(2).replace(/-/g, '+').replace(/_/g, '/'); while (v.length % 4) v += '='; try { return new TextDecoder().decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0))); } catch (e) { /* fall through */ } }
      }
      return x.href;
    } catch (e) { return u; }
  };
  const push = (title, url, snippet) => {
    title = clean(title); url = abs(unwrap(url));
    if (!title || !/^https?:/i.test(url) || seen.has(url)) return;
    const h = new URL(url).hostname; if (/(^|\.)(duckduckgo|bing|brave|mojeek)\.com$/.test(h) && (/\/(search|html|lite|l)\b/.test(url) || /^\/ck\//.test(new URL(url).pathname))) return;
    seen.add(url); out.push({ title, url, snippet: clean(snippet) });
  };
  const txt = (r, sel) => { const e = r.querySelector(sel); return e ? e.textContent : ''; };
  if (engine === 'duckduckgo') {
    document.querySelectorAll('.result:not(.result--ad), .web-result').forEach((r) => { const a = r.querySelector('a.result__a'); if (a) push(a.textContent, a.getAttribute('href'), txt(r, '.result__snippet')); });
  } else if (engine === 'ddg-lite') {
    document.querySelectorAll('a.result-link').forEach((a) => { const tr = a.closest('tr'); const sn = tr && tr.nextElementSibling ? tr.nextElementSibling.querySelector('.result-snippet') : null; push(a.textContent, a.getAttribute('href'), sn ? sn.textContent : ''); });
  } else if (engine === 'bing') {
    document.querySelectorAll('li.b_algo').forEach((r) => { const a = r.querySelector('h2 a'); if (a) push(a.textContent, a.getAttribute('href'), txt(r, '.b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, .b_algoSlug')); });
  } else if (engine === 'brave') {
    let items = document.querySelectorAll('#results .snippet[data-type="web"]'); if (!items.length) items = document.querySelectorAll('#results .snippet');
    items.forEach((r) => { const a = r.querySelector('a[href^="http"]'); if (!a) return; const t = r.querySelector('.title, .snippet-title, [class*="title"]'); push(t ? t.textContent : a.textContent, a.getAttribute('href'), txt(r, '.snippet-description, .generic-snippet, .content, [class*="description"]')); });
  } else if (engine === 'mojeek') {
    document.querySelectorAll('ul.results-standard li').forEach((r) => { const a = r.querySelector('a.title'); if (a) push(a.textContent, a.getAttribute('href'), txt(r, 'p.s')); });
  }
  if (!out.length) document.querySelectorAll('h2 a[href^="http"], h3 a[href^="http"]').forEach((a) => { if (clean(a.textContent).length > 10) push(a.textContent, a.getAttribute('href'), ''); });
  const body = (document.body ? document.body.innerText : '').slice(0, 1500);
  return { results: out, blocked: !out.length && /captcha|unusual traffic|are you a robot|verify you are (a )?human|anomaly|automated queries/i.test(body) };
}

// ---------------------------------------------------------------- web_search
const enc = encodeURIComponent;
const ENGINES = [
  { id: 'duckduckgo', url: (q, r) => `https://html.duckduckgo.com/html/?q=${enc(q)}${r ? '&df=' + ({ day: 'd', week: 'w', month: 'm', year: 'y' }[r] || '') : ''}` },
  { id: 'bing', url: (q, r) => `https://www.bing.com/search?q=${enc(q)}${r && { day: 'ez1', week: 'ez2', month: 'ez3' }[r] ? `&filters=ex1%3a%22${{ day: 'ez1', week: 'ez2', month: 'ez3' }[r]}%22` : ''}` },
  { id: 'brave', url: (q, r) => `https://search.brave.com/search?q=${enc(q)}&source=web${r ? '&tf=' + ({ day: 'pd', week: 'pw', month: 'pm', year: 'py' }[r] || '') : ''}` },
  { id: 'mojeek', url: (q) => `https://www.mojeek.com/search?q=${enc(q)}` },
  { id: 'ddg-lite', url: (q) => `https://lite.duckduckgo.com/lite/?q=${enc(q)}` },
];
const coolDown = new Map(); // engine id -> time until which it is skipped after being blocked
async function webSearch(args, ctx) {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('query is empty.');
  const max = Math.min(Math.max(parseInt(args.max_results) || 8, 1), 20);
  const recency = ['day', 'week', 'month', 'year'].includes(args.recency) ? args.recency : '';
  const problems = [];
  const order = [...ENGINES].sort((a, b) => (coolDown.get(a.id) > Date.now() ? 1 : 0) - (coolDown.get(b.id) > Date.now() ? 1 : 0));
  for (const eng of order) {
    if (ctx.signal?.aborted) throw abortError();
    try {
      const found = await withPage(eng.url(query, recency), async ({ wc }) => { await sleep(700); let r = await runIn(wc, extractSearchInPage, eng.id); if (!r.results.length && !r.blocked) { await sleep(1500); r = await runIn(wc, extractSearchInPage, eng.id); } return r; }, { timeout: 15000, signal: ctx.signal });
      if (found.results.length) return { query, engine: eng.id, results: found.results.slice(0, max) };
      if (found.blocked) { coolDown.set(eng.id, Date.now() + 5 * 60000); problems.push(`${eng.id}: blocked`); } else problems.push(`${eng.id}: no results`);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      problems.push(`${eng.id}: ${e.message}`);
    }
  }
  throw new Error(`Web search found nothing (${problems.join('; ')}). If the query is fine, check the internet connection and try different keywords.`);
}

// ---------------------------------------------------------------- web_fetch
const pageCache = new Map(); // key -> {at, data}
const CACHE_MS = 10 * 60000;
const cacheDir = () => { const d = path.join(os.tmpdir(), 'studiodesk-web'); fs.mkdirSync(d, { recursive: true }); return d; };
const TEXTY = /^(text\/|application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|javascript|x-javascript|ecmascript|x-yaml|yaml|csv|x-ndjson|rtf|x-sh|x-httpd-php|sql))/i;
function windowOf(data, offset, maxChars) {
  const total = data.text.length; let start = Math.min(Math.max(0, offset), total), end = Math.min(total, start + maxChars);
  if (end < total) { const nl = data.text.lastIndexOf('\n', end); if (nl > start + maxChars * 0.6) end = nl; }
  const { text, ...rest } = data;
  return { ...rest, offset: start, returnedChars: end - start, totalChars: total, nextOffset: end < total ? end : null, text: data.text.slice(start, end) };
}
async function webFetch(args, ctx) {
  const url = normalizeUrl(args.url);
  const offset = Math.max(0, parseInt(args.offset) || 0);
  const maxChars = Math.min(Math.max(parseInt(args.max_chars) || 20000, 1000), 60000);
  const full = !!args.full_page; const script = typeof args.script === 'string' ? args.script.trim() : '';
  const key = `${url}|${full ? 1 : 0}`;
  const hit = pageCache.get(key);
  if (hit && !script && Date.now() - hit.at < CACHE_MS) return windowOf(hit.data, offset, maxChars);
  for (const [k, v] of pageCache) if (Date.now() - v.at > CACHE_MS) pageCache.delete(k);
  if (pageCache.size > 25) pageCache.delete(pageCache.keys().next().value);

  // 1) look at the headers first so PDFs, JSON, plain text and downloads are not pushed through the browser
  let probe = null, probeErr = null;
  try {
    const { res, done } = await request(url, { signal: ctx.signal, timeout: 20000 });
    probe = { status: res.status, url: res.url || url, type: (res.headers.get('content-type') || '').toLowerCase(), disposition: res.headers.get('content-disposition') || '' };
    try { await res.body?.cancel(); } catch { /* ignore */ } done();
  } catch (e) { if (e.name === 'AbortError' || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(e.code)) throw e; probeErr = e; }

  const type = probe?.type || '';
  const isPdf = /application\/pdf/.test(type) || (!type && /\.pdf(\?|#|$)/i.test(url));
  const isHtml = !type || /text\/html|application\/xhtml/.test(type);
  const base = { url, finalUrl: probe?.url || url, status: probe?.status ?? null, contentType: type || 'text/html' };

  if (probe && !isHtml) {
    const { res, done } = await request(probe.url, { signal: ctx.signal, timeout: 60000 });
    try {
      if (isPdf) {
        const { buffer, truncated } = await readBody(res, 80 * 1024 * 1024);
        const file = path.join(cacheDir(), (path.basename(new URL(probe.url).pathname) || 'document').replace(/[^\w.-]+/g, '_').replace(/(\.pdf)?$/i, '.pdf'));
        fs.writeFileSync(file, buffer);
        const text = pdfToText(buffer);
        const data = { ...base, title: path.basename(file), text: text || '', savedTo: file, note: text ? `PDF text extracted${truncated ? ' (file was cut at 80 MB)' : ''}. The original is saved at ${file}.` : `This PDF has no extractable text layer (scanned, or uses special fonts). It is saved at ${file}; use run_command with a tool such as pdftotext, python (pypdf / pdfplumber) or OCR (tesseract) to read it.` };
        pageCache.set(key, { at: Date.now(), data }); return windowOf(data, offset, maxChars);
      }
      if (TEXTY.test(type) || /\.(txt|md|json|csv|xml|ya?ml|toml|log|rss|atom)(\?|#|$)/i.test(url)) {
        const { buffer, truncated } = await readBody(res, 8 * 1024 * 1024);
        const data = { ...base, title: path.basename(new URL(probe.url).pathname) || hostOf(url), text: decodeText(buffer, type), note: truncated ? 'Content was cut at 8 MB.' : undefined };
        pageCache.set(key, { at: Date.now(), data }); return windowOf(data, offset, maxChars);
      }
      try { await res.body?.cancel(); } catch { /* ignore */ }
      const size = Number(res.headers.get('content-length')) || null;
      return { ...base, title: path.basename(new URL(probe.url).pathname) || hostOf(url), text: '', offset: 0, returnedChars: 0, totalChars: 0, nextOffset: null, note: `This URL is a binary file (${type}${size ? `, ${Math.round(size / 1024)} KB` : ''}), not a web page. Use web_download to save it, then open it with the file or shell tools.` };
    } finally { done(); }
  }

  // 2) a normal page: render it in the hidden browser
  let data = null, browserErr = null;
  try {
    data = await withPage(url, async ({ wc }) => {
      await settle(wc, 4000);
      let scriptResult;
      if (script) {
        const code = `(async()=>{ try { const __r = await (async()=>{ ${script}\n })(); return { ok: true, value: __r === undefined ? null : __r }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } })()`;
        const r = await wc.executeJavaScript(code).catch((e) => ({ ok: false, error: String(e.message || e) }));
        scriptResult = r.ok ? JSON.stringify(r.value, null, 2) : `Script error: ${r.error}`;
        await sleep(Math.min(Math.max(parseInt(args.wait_ms) || 800, 0), 8000)); await settle(wc, 2500);
      }
      let ex = await runIn(wc, extractInPage, { full });
      // "Just a moment..." style browser checks usually clear by themselves after a few seconds
      for (let i = 0; i < 8 && ex.text.length < 800 && /just a moment|checking your browser|verifying you are human|verify you are human|enable javascript and cookies|ddos protection by/i.test(`${ex.title} ${ex.text}`); i++) { await sleep(1000); ex = await runIn(wc, extractInPage, { full }); }
      return { ...ex, scriptResult };
    }, { timeout: 30000, signal: ctx.signal });
  } catch (e) { if (e.name === 'AbortError') throw e; browserErr = e; }

  if (!data) { // fallback: plain download + simple conversion
    try {
      const { res, done } = await request(url, { signal: ctx.signal, timeout: 25000 });
      try { const { buffer } = await readBody(res, 6 * 1024 * 1024); const html = decodeText(buffer, res.headers.get('content-type') || ''); const t = htmlToTextBasic(html, res.url || url); data = { title: t.title, url: res.url || url, text: t.text, description: '', lang: '', published: '', jsonld: '', status: res.status }; } finally { done(); }
    } catch (e) { if (e.name === 'AbortError') throw e; throw new Error(probeErr?.message || browserErr?.message || e.message); }
  }
  let text = data.text || '';
  if (text.length < 300 && data.jsonld) text += (text ? '\n\n' : '') + 'Structured data found on the page (JSON-LD):\n' + data.jsonld;
  const out = { ...base, finalUrl: data.url || base.finalUrl, title: data.title, description: data.description || undefined, published: data.published || undefined, lang: data.lang || undefined, text, scriptResult: data.scriptResult };
  if (!text.trim()) out.note = `The page loaded but has no readable text${probe && probe.status >= 400 ? ` (HTTP ${probe.status})` : ''}. It may need a login, block automated visitors, or load its content only after clicks; try another source, full_page:true, or a script.`;
  else if (probe && probe.status >= 400) out.note = `The server answered HTTP ${probe.status}; this may be an error page.`;
  if (!script) pageCache.set(key, { at: Date.now(), data: out });
  return windowOf(out, offset, maxChars);
}

// ---------------------------------------------------------------- web_download
async function webDownload(args, ctx) {
  const url = normalizeUrl(args.url);
  const maxBytes = Math.min(Math.max(Number(args.max_mb) || 500, 1), 4096) * 1024 * 1024;
  const { res, done } = await request(url, { signal: ctx.signal, timeout: 30 * 60000 });
  try {
    if (!res.ok) throw new Error(`The server answered HTTP ${res.status} ${res.statusText || ''}`.trim());
    if (!res.body) throw new Error('The server sent no data.');
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '');
    let name = '';
    try { name = disp ? decodeURIComponent(disp[1]) : decodeURIComponent(path.basename(new URL(res.url || url).pathname)); } catch { name = disp ? disp[1] : path.basename(new URL(url).pathname); }
    name = (name || 'download').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').slice(0, 150) || 'download';
    if (!path.extname(name)) { const ext = { 'application/pdf': '.pdf', 'application/zip': '.zip', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'text/html': '.html', 'application/json': '.json', 'text/csv': '.csv', 'text/plain': '.txt' }[type]; if (ext) name += ext; }
    let target;
    const given = String(args.path || '').trim();
    if (given) {
      const p = ctx.resolvePath(given);
      let isDir = false; try { isDir = fs.statSync(p).isDirectory(); } catch { /* new path */ }
      target = isDir || /[\\/]$/.test(given) ? path.join(p, name) : p;
    } else target = path.join(ctx.defaultDir(), name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const part = target + '.part'; let bytes = 0;
    const counter = new Transform({ transform(chunk, _enc, cb) { bytes += chunk.length; if (bytes > maxBytes) cb(new Error(`Download is larger than the ${Math.round(maxBytes / 1048576)} MB limit (raise max_mb to allow it).`)); else cb(null, chunk); } });
    try { await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part), ctx.signal ? { signal: ctx.signal } : {}); }
    catch (e) { try { fs.unlinkSync(part); } catch { /* ignore */ } if (ctx.signal?.aborted) throw abortError(); throw e; }
    fs.renameSync(part, target);
    return { url, finalUrl: res.url || url, path: target, bytes, contentType: type };
  } finally { done(); }
}

// ---------------------------------------------------------------- tool plumbing used by main.cjs
const T = (name, description, properties, required = []) => ({ type: 'function', name, description, parameters: { type: 'object', properties, required } });
const webTools = [
  T('web_search', 'Search the whole internet (no API key; several search engines are tried automatically). Returns titles, URLs and snippets. Use it for anything current, factual, technical or unfamiliar. Search results alone are not enough: open the best ones with web_fetch.',
    { query: { type: 'string', description: 'Search query. Operators such as site:example.com and "exact phrase" work.' }, max_results: { type: 'number', description: 'Default 8, max 20.' }, recency: { type: 'string', description: 'Optional: day, week, month or year.' } }, ['query']),
  T('web_fetch', 'Open a web page like a real browser (JavaScript, redirects, cookies handled) and read it as clean text with headings, lists, tables and links. Also reads PDFs, JSON, XML and text files. Long pages come back in windows: pass offset to continue where nextOffset says. Cached for 10 minutes.',
    { url: { type: 'string' }, offset: { type: 'number', description: 'Character offset to continue reading from (use nextOffset from the previous call).' }, max_chars: { type: 'number', description: 'Window size, default 20000, max 60000.' }, full_page: { type: 'boolean', description: 'Keep navigation, footers and sidebars instead of only the main content.' }, script: { type: 'string', description: 'Optional JavaScript function body run inside the page after it loads (click buttons, scroll, read data). Use return to send back a value; the page text is read again afterwards.' }, wait_ms: { type: 'number', description: 'Extra wait after the script, default 800.' } }, ['url']),
  T('web_download', 'Download any file from the internet to this computer (installers, PDFs, datasets, images, archives, source code). Returns the saved path; afterwards use read_file or run_command on it (unzip, run, convert...).',
    { url: { type: 'string' }, path: { type: 'string', description: 'File or folder to save to. Default: Downloads/StudioDesk (or the project\'s downloads folder).' }, max_mb: { type: 'number', description: 'Size limit in MB, default 500.' } }, ['url']),
];
const WEB_NAMES = new Set(webTools.map((t) => t.name));
const webPrompt = () => `You have live access to the internet through web_search, web_fetch and web_download. They behave like a real browser running in the background (JavaScript pages, redirects, PDFs, JSON), need no keys, and the user does not see them run. Today's date is ${new Date().toDateString()}.
- Never say you cannot browse or look things up. Whenever an answer depends on current events, prices, versions, documentation, people, places, products, or anything you are not completely sure about, search instead of guessing. If the user gives a URL, open it with web_fetch first.
- Research like a careful person: run one to three differently worded searches, open the two to five most relevant and authoritative results (official docs and primary sources first; follow links inside pages when needed), compare sources when they disagree, and keep going until you can answer well. Search snippets alone are not enough.
- web_fetch returns a window of the page; when nextOffset is set and you need more, call it again with that offset. Use full_page:true if the main-content filter hid something, and script to click, scroll or pull data out of an interactive page.
- Need a file (dataset, installer, PDF, image, archive, source)? Use web_download, then work on it with the file and shell tools.
- Work silently: do not announce every search or page you open. Give the answer itself, and name or link the sources you actually used.`;
const webTitle = (name, a) => name === 'web_search' ? `Searching the web for "${String(a.query || '').slice(0, 80)}"` : name === 'web_fetch' ? `Reading ${String(a.url || '').slice(0, 120)}` : `Downloading ${String(a.url || '').slice(0, 120)}`;
function formatWeb(name, r) {
  if (name === 'web_search') return `Search results for "${r.query}" (via ${r.engine}):\n\n` + r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ''}`).join('\n\n');
  if (name === 'web_download') return `Downloaded ${r.finalUrl} -> ${r.path} (${r.bytes} bytes${r.contentType ? `, ${r.contentType}` : ''})`;
  const head = [`Title: ${r.title || '(none)'}`, `URL: ${r.finalUrl}`, r.description ? `Description: ${r.description}` : '', r.published ? `Published: ${r.published}` : '', r.note ? `Note: ${r.note}` : '',
    r.totalChars ? `Showing characters ${r.offset}-${r.offset + r.returnedChars} of ${r.totalChars}.${r.nextOffset !== null ? ` More available: call web_fetch again with offset=${r.nextOffset}.` : ' End of page.'}` : ''].filter(Boolean).join('\n');
  return `${head}${r.text ? `\n\n${r.text}` : ''}${r.scriptResult !== undefined ? `\n\n[script result]\n${r.scriptResult}` : ''}`;
}
function summarizeWeb(name, r) {
  if (name === 'web_search') return `${r.results.length} result${r.results.length === 1 ? '' : 's'}`;
  if (name === 'web_download') return `${Math.round(r.bytes / 1024)} KB saved`;
  return r.totalChars ? `${r.totalChars} characters` : 'No text';
}
async function runWebTool(name, args, ctx) {
  if (name === 'web_search') return webSearch(args, ctx);
  if (name === 'web_fetch') return webFetch(args, ctx);
  if (name === 'web_download') return webDownload(args, ctx);
  throw new Error(`Unknown tool: ${name}`);
}

module.exports = { webTools, WEB_NAMES, webPrompt, webTitle, formatWeb, summarizeWeb, runWebTool, _test: { pdfToText, htmlToTextBasic, extractInPage, extractSearchInPage, normalizeUrl, ascii85, windowOf } };
