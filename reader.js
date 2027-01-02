// Opens web pages and pictures for the quiz assistant, and turns pages into text.
// Anyone who can reach the site can use this, so unless told otherwise it only
// connects to public addresses, never to the network this server runs on.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Parser } from 'htmlparser2';

const PART = 12_000; // characters of a page shown at once
const AROUND = 700; // characters either side of something found
const MAX_PAGE = 600_000; // characters, longer than a film script
const MAX_PAGE_BYTES = 8_000_000;
const MAX_IMAGE_BYTES = 3_000_000;
const MAX_LINKS = 40;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const KEPT = 20; // pages, so reading on or looking for something else is free

// ---- connecting, but only to public addresses ----

const PRIVATE = new BlockList();
for (const [network, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) PRIVATE.addSubnet(network, bits);

// IPv4 only: machines at home often have public IPv6 addresses, so those cannot be told apart.
export const isPublic = (ip, port) => isIP(ip) === 4 && !PRIVATE.check(ip) && [80, 443].includes(port);

// One request, without following redirects. The address is checked as the connection
// is made, so a name cannot point somewhere else between the check and the request.
function request(url, { accept, signal, resolve, allowed }) {
  return new Promise((done, fail) => {
    const secure = url.protocol === 'https:';
    const port = Number(url.port) || (secure ? 443 : 80);
    const refused = new Error('not a public address');
    // Names are checked below, but an address in the link is never looked up.
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && !allowed(url.hostname, port)) return fail(refused);
    const lookup = (host, options, found) => resolve(host, { family: 4 }, (error, ip) => {
      if (error) return found(error);
      if (!allowed(ip, port)) return found(refused);
      return options.all ? found(null, [{ address: ip, family: 4 }]) : found(null, ip, 4);
    });
    return (secure ? https : http).get(url, {
      agent: false, lookup, signal,
      headers: { accept, 'accept-encoding': 'gzip, deflate, br', 'accept-language': 'en', 'user-agent': 'Mozilla/5.0 (compatible; QuizAssistant/1.0)' },
    }, done).on('error', fail);
  });
}

const UNPACK = { gzip: createGunzip, 'x-gzip': createGunzip, deflate: createInflate, br: createBrotliDecompress };

async function open(address, { limit, ...options }) {
  let url = new URL(address);
  for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
    if (!keyOf(url.href)) throw new Error('not a web address');
    const res = await request(url, options);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.destroy();
      url = new URL(res.headers.location, url);
      continue;
    }
    const unpack = UNPACK[res.headers['content-encoding']?.toLowerCase()];
    const body = unpack ? pipeline(res, unpack(), () => {}) : res; // errors reach the loop below
    const chunks = [];
    let size = 0;
    for await (const chunk of body) {
      size += chunk.length;
      if (size > limit) { res.destroy(); throw new Error('too large'); }
      chunks.push(chunk);
    }
    return { status: res.statusCode, type: res.headers['content-type'] ?? '', url: url.href, bytes: Buffer.concat(chunks) };
  }
  throw new Error('too many redirects');
}

// ---- which addresses may be opened ----

// The same address, however it was written.
function keyOf(address) {
  try {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined;
    return url.host.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '') + url.search;
  } catch {
    return undefined;
  }
}
const LINK = /(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"]*)?/gi;
export function linksIn(text) {
  return (text.match(LINK) ?? []).map((found) => {
    const link = found.replace(/[.,;:!?'’]+$/, '').replace(/^([^(]*)\)+$/, '$1');
    return /^https?:/i.test(link) ? link : `https://${link}`;
  });
}

// Links the quiz master gave, and ones found by searching and reading. The model
// cannot make up others, so a page cannot trick it into sending the quiz
// somewhere by putting it in an address.
const MAX_KNOWN = 1000;
export function allow(known, links) {
  return [...new Set([...known, ...links.map(keyOf).filter(Boolean)])].slice(-MAX_KNOWN);
}
export const isAllowed = (known, link) => known.includes(keyOf(link));

// ---- tidying a page, and picking parts of it ----

function decode({ bytes, type }) {
  const start = bytes.subarray(0, 2048).toString('latin1');
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(start)?.[1];
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

// Menus, code and controls, none of which are worth reading.
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'nav', 'footer', 'aside', 'button', 'select', 'textarea']);
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'ul', 'ol', 'dl', 'table', 'blockquote', 'pre', 'figure',
  'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'form']);
const LINES = new Set(['li', 'tr', 'dt', 'dd']);

// Text with its line breaks, and markers where the pictures were.
export function readHtml(html, address) {
  const images = [];
  const links = [];
  let base = address;
  let title = '';
  let text = '';
  let skipping = 0;
  let pre = 0;
  let inTitle = false;
  let link; // the one being read
  const absolute = (href) => {
    try {
      const url = new URL(href, base).href;
      return url.length <= 2000 && keyOf(url) ? url : undefined;
    } catch {
      return undefined;
    }
  };
  const parser = new Parser({
    onopentag(tag, attributes) {
      if (SKIP.has(tag)) skipping += 1;
      if (tag === 'title' && !title) inTitle = true;
      if (tag === 'base' && attributes.href) base = absolute(attributes.href) ?? base;
      if (skipping) return;
      if (tag === 'pre') pre += 1;
      if (tag === 'br') text += '\n';
      else if (BLOCKS.has(tag)) text += '\n\n';
      else if (LINES.has(tag)) text += tag === 'li' ? '\n- ' : '\n';
      else if ((tag === 'td' || tag === 'th') && !/(^|\s)$/.test(text)) text += ' ';
      if (tag === 'a') {
        const url = attributes.href && absolute(attributes.href);
        link = url && keyOf(url) !== keyOf(address) ? { from: text.length, url } : undefined;
      }
      if (tag === 'img') {
        // Pages that load pictures late keep the real address elsewhere.
        const url = [attributes['data-src'], attributes.src].filter(Boolean).map(absolute).find(Boolean);
        if (!url || new URL(url).pathname.endsWith('.svg')) return; // mostly icons, and models cannot see them
        images.push({ about: (attributes.alt ?? '').trim().slice(0, 200), url });
        text += `${/(^|\s)$/.test(text) ? '' : ' '}[picture ${images.length}] `;
      }
    },
    ontext(words) {
      if (inTitle) title += words;
      else if (!skipping && text.length < MAX_PAGE) text += pre ? words : words.replace(/\s+/g, ' ').slice(/^\s/.test(words) && /(^|\s)$/.test(text) ? 1 : 0);
    },
    onclosetag(tag) {
      if (tag === 'title') inTitle = false;
      if (SKIP.has(tag)) skipping = Math.max(0, skipping - 1);
      if (skipping) return;
      if (tag === 'pre') pre = Math.max(0, pre - 1);
      if (BLOCKS.has(tag)) text += '\n\n';
      if (tag === 'a' && link) {
        const label = text.slice(link.from).replace(/\s+/g, ' ').trim().slice(0, 200);
        if (label) links.push({ text: label, url: link.url });
        link = undefined;
      }
    },
  }, { decodeEntities: true });
  parser.end(html);
  return { title: title.replace(/\s+/g, ' ').trim().slice(0, 300), text: tidy(text), images, links };
}

const tidy = (text) => text.slice(0, MAX_PAGE).replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '')
  .replace(/\n{3,}/g, '\n\n').trim();

// Breaks between lines, so a verse or a line of dialogue is not cut in half.
function split(text) {
  const parts = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + PART, text.length);
    const line = text.lastIndexOf('\n', end);
    if (end < text.length && line > at + PART / 2) end = line + 1;
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

function passages(text, words) {
  const lower = text.toLowerCase();
  const hits = [];
  for (const word of words.map((w) => w.toLowerCase().trim()).filter(Boolean)) {
    for (let at = lower.indexOf(word); at !== -1 && hits.length < 500; at = lower.indexOf(word, at + word.length)) hits.push(at);
  }
  const ranges = [];
  for (const at of hits.sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && at - AROUND <= last[1]) last[1] = at + AROUND;
    else ranges.push([Math.max(0, at - AROUND), at + AROUND]);
  }
  let room = PART;
  const found = [];
  for (const [from, to] of ranges) {
    if (room <= 0) break;
    found.push(text.slice(from, Math.min(to, from + room)));
    room -= to - from;
  }
  return { matches: hits.length, text: found.join('\n…\n') };
}

// What the model sees of a page: one part of it, or the passages around some words.
export function excerpt(page, { find = [], part = 1 } = {}) {
  const parts = split(page.text);
  const found = find.length ? passages(page.text, find) : undefined;
  if (!found && part > parts.length) throw new Error(`That page has ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}.`);
  const text = found ? found.text : parts[part - 1];
  const shown = new Set([...text.matchAll(/\[picture (\d+)\]/g)].map((m) => Number(m[1])));
  const wanted = find.map((w) => w.toLowerCase());
  const matching = page.links.filter((l) => wanted.some((w) => l.text.toLowerCase().includes(w)));
  return {
    title: page.title, url: page.url,
    ...(found ? { matches: found.matches } : { part }),
    parts: parts.length,
    text,
    pictures: page.images.map((image, i) => ({ picture: i + 1, ...image })).filter((image) => shown.has(image.picture)).slice(0, MAX_LINKS),
    links: (matching.length ? matching : page.links).slice(0, MAX_LINKS),
  };
}

// ---- reading ----

const IMAGES = [
  ['image/jpeg', (b) => b.readUIntBE(0, 3) === 0xffd8ff],
  ['image/png', (b) => b.readUInt32BE(0) === 0x89504e47],
  ['image/gif', (b) => b.toString('latin1', 0, 4) === 'GIF8'],
  ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
];

// `allowPrivate` lifts the limits on where it may connect. Tests swap `resolve` and
// `allowed`, to use a server on this machine.
export function createReader({
  dailyPages = 200, allowPrivate = false, resolve = dns.lookup, allowed = allowPrivate ? () => true : isPublic,
} = {}) {
  const pages = new Map(); // key -> page, oldest first
  let today;
  let used = 0;

  function spend() {
    const date = new Date().toISOString().slice(0, 10);
    if (date !== today) { today = date; used = 0; }
    if (used >= dailyPages) throw new Error('Today’s limit for opening pages and pictures has been reached. Carry on without them, and say so.');
    used += 1;
  }

  async function get(address, limit, accept, signal) {
    spend();
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await open(address, { limit, accept, resolve, allowed, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (error) {
      signal?.throwIfAborted();
      console.error('Web reader:', error.code ?? error.message);
      throw new Error(error.message === 'too large' ? 'That is too large to open.' : 'That could not be opened. Try another one.');
    }
  }

  async function read(address, { signal } = {}) {
    const key = keyOf(address);
    const kept = pages.get(key);
    if (kept) return kept;
    const found = await get(address, MAX_PAGE_BYTES, 'text/html,application/xhtml+xml,text/plain;q=0.9', signal);
    if (found.status >= 400) throw new Error(`That page could not be read (error ${found.status}). Try another one.`);
    const isHtml = /html/i.test(found.type);
    if (!isHtml && !/^text\//i.test(found.type)) throw new Error('That is not a page of text. Try another one.');
    const body = decode(found);
    const page = { url: address, ...(isHtml ? readHtml(body, found.url) : { title: '', text: tidy(body), images: [], links: [] }) };
    if (!page.text) throw new Error('That page has no text that can be read. It may need a browser to show it. Try another one.');
    pages.set(key, page);
    if (pages.size > KEPT) pages.delete(pages.keys().next().value);
    return page;
  }

  // Resolves with a data URL, in a format that models can see.
  async function picture(address, { signal } = {}) {
    const { status, bytes } = await get(address, MAX_IMAGE_BYTES, 'image/jpeg,image/png,image/webp,image/gif', signal);
    const type = status < 400 && bytes.length > 12 && IMAGES.find(([, matches]) => matches(bytes))?.[0];
    if (!type) throw new Error('That is not a picture that can be shown. Try another one.');
    return `data:${type};base64,${bytes.toString('base64')}`;
  }

  return { read, picture };
}
