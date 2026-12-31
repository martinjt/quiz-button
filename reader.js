// Reads web pages and pictures for the quiz assistant. Outside services open every
// address: Jina Reader, or anything that answers like it, for pages, and an image
// proxy for pictures. This server only ever connects to those two, so nobody can use
// it to reach the network it runs on.
const PART = 12_000; // characters of a page shown at once
const AROUND = 700; // characters either side of something found
const MAX_PAGE = 600_000; // characters, longer than a film script
const MAX_LINKS = 40;
const MAX_IMAGE_BYTES = 1_000_000;
const IMAGE_SIZE = 768; // pixels along the longest side
const KEPT = 20; // pages, so reading on or looking for something else is free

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
// cannot make up others, so a page cannot trick it into sending the quiz somewhere
// by putting it in an address.
const MAX_KNOWN = 1000;
export function allow(known, links) {
  return [...new Set([...known, ...links.map(keyOf).filter(Boolean)])].slice(-MAX_KNOWN);
}
export const isAllowed = (known, link) => known.includes(keyOf(link));

// ---- tidying a page, and picking parts of it ----

function tidy(markdown) {
  const images = [];
  const text = markdown.slice(0, MAX_PAGE)
    .replace(/!\[([^\]\n]{0,500})\]\((\S{1,2000}?)(?: "[^"\n]*")?\)/g, (_, alt, url) => {
      if (!keyOf(url)) return '';
      images.push({ about: alt.replace(/^Image \d+(: )?/, '').slice(0, 200), url });
      return `[picture ${images.length}]`;
    })
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, images };
}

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
    title: page.title, url: page.url, warning: page.warning,
    ...(found ? { matches: found.matches } : { part }),
    parts: parts.length,
    text,
    pictures: page.images.map((image, i) => ({ picture: i + 1, ...image })).filter((image) => shown.has(image.picture)).slice(0, MAX_LINKS),
    links: (matching.length ? matching : page.links).slice(0, MAX_LINKS),
  };
}

// ---- the services ----

export function createReader({
  apiKey, url = 'https://r.jina.ai/', imageUrl = 'https://wsrv.nl/', dailyPages = 200,
}) {
  const pages = new Map(); // key -> page, oldest first
  let today;
  let used = 0;

  function spend() {
    const date = new Date().toISOString().slice(0, 10);
    if (date !== today) { today = date; used = 0; }
    if (used >= dailyPages) throw new Error('Today’s limit for reading pages has been reached. Carry on without them, and say so.');
    used += 1;
  }

  // Gives the response and its body, stopping as soon as it is over the limit.
  async function get(what, address, options, signal, limit) {
    const timeout = AbortSignal.timeout(60_000);
    try {
      const res = await fetch(address, {
        ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > limit) throw new Error('too large');
        chunks.push(chunk);
      }
      return { status: res.status, ok: res.ok, body: Buffer.concat(chunks) };
    } catch (error) {
      signal?.throwIfAborted();
      console.error(`${what}:`, error.cause?.code ?? error.message);
      throw new Error(error.message === 'too large' ? 'That is too large to open.' : 'That could not be opened.');
    }
  }

  async function read(address, { signal } = {}) {
    const key = keyOf(address);
    const kept = pages.get(key);
    if (kept) return kept;
    spend();
    // Options go in the body, as a proxy in between may not pass on unusual headers.
    const { status, ok, body } = await get('Page reader', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify({ url: address, retainLinks: 'text', retainImages: 'all', withLinksSummary: true }),
    }, signal, 10_000_000);
    let data;
    try {
      ({ data } = JSON.parse(body.toString()));
    } catch { /* reported below */ }
    if (!ok || typeof data?.content !== 'string') {
      console.error('Page reader:', status);
      throw new Error(status === 429 ? 'The page reader is busy. Try again later.' : 'That page could not be read. Try another one.');
    }
    const { text, images } = tidy(data.content);
    if (!text) throw new Error('That page has no text that can be read. Try another one.');
    const here = keyOf(address);
    const links = Object.entries(data.links ?? {})
      .map(([label, link]) => ({ text: label.slice(0, 200), url: String(link) }))
      .filter((l) => keyOf(l.url) && keyOf(l.url) !== here && l.url.length <= 2000);
    const page = {
      title: String(data.title ?? '').slice(0, 300), url: address, text, images, links,
      warning: data.warning ? String(data.warning).slice(0, 300) : undefined,
    };
    pages.set(key, page);
    if (pages.size > KEPT) pages.delete(pages.keys().next().value);
    return page;
  }

  // Resolves with a small JPEG as a data URL. The proxy converts whatever it was.
  async function picture(address, { signal } = {}) {
    if (!keyOf(address)) throw new Error('That is not a web address.');
    spend();
    const from = new URL(imageUrl);
    for (const [name, value] of Object.entries({ url: address, w: IMAGE_SIZE, h: IMAGE_SIZE, fit: 'inside', we: '', output: 'jpg' })) {
      from.searchParams.set(name, value);
    }
    const { ok, body } = await get('Image proxy', from, {}, signal, MAX_IMAGE_BYTES);
    if (!ok || body.length < 4 || body.readUIntBE(0, 3) !== 0xffd8ff) throw new Error('That picture could not be opened. Try another one.');
    return `data:image/jpeg;base64,${body.toString('base64')}`;
  }

  return { read, picture };
}
