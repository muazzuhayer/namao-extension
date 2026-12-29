import { classify, extOf, fileName, isUnsupported, isWeb } from './common.js';

const MAX_ITEMS = 300;
const MIN_IMAGE_BYTES = 10 * 1024;
const store = chrome.storage.session;

// Every read-modify-write of session storage goes through one chain, so none is lost.
let chain = Promise.resolve();
function update(key, fallback, fn) {
  const run = chain.then(async () => {
    const value = (await store.get(key))[key] ?? fallback;
    const next = await fn(value);
    if (next !== undefined) await store.set({ [key]: next });
    return next ?? value;
  });
  chain = run.catch((e) => console.warn('storage', e));
  return run;
}
const tabKey = (id) => `tab:${id}`;

// ---------- Finding media ----------
const header = (d, name) => d.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value || '';

chrome.webRequest.onHeadersReceived.addListener((d) => {
  if (d.tabId < 0 || d.statusCode >= 300) return;
  const mime = header(d, 'content-type');
  if (d.type === 'main_frame' && /html/i.test(mime)) {
    update(tabKey(d.tabId), [], () => []).then(() => badge(d.tabId));
    return;
  }
  const c = classify(d.url, mime);
  if (!c || isUnsupported(d.url) || isUnsupported(d.initiator)) return;
  // For a stream this would be the size of the playlist, not of the video.
  const size = c.stream ? 0 : Number(header(d, 'content-range').split('/')[1]) || (d.statusCode === 206 ? 0 : Number(header(d, 'content-length'))) || 0;
  if (c.kind === 'image' && size && size < MIN_IMAGE_BYTES) return;
  if (c.kind === 'file' && !['main_frame', 'sub_frame', 'object', 'other'].includes(d.type)) return;
  addItems(d.tabId, [{ url: d.url, ...c, size, page: d.documentUrl || d.initiator || '' }]);
}, { urls: ['http://*/*', 'https://*/*'] }, ['responseHeaders']);

chrome.tabs.onRemoved.addListener((id) => store.remove(tabKey(id)));

async function addItems(tabId, found) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  await update(tabKey(tabId), [], (items) => {
    for (const f of found) {
      if (!isWeb(f.url) || isUnsupported(f.url)) continue;
      // Some players ask for one file in byte pieces; the address without the range is the whole file.
      const u = new URL(f.url);
      u.hash = ''; u.searchParams.delete('bytestart'); u.searchParams.delete('byteend');
      const url = u.href === new URL(f.url.split('#')[0]).href ? f.url.split('#')[0] : u.href;
      const old = items.find((i) => i.url === url);
      if (old) {
        old.size ||= f.size; old.width ||= f.width; old.height ||= f.height;
      } else if (items.length < MAX_ITEMS) {
        items.push({ title: tab.title || '', page: tab.url || '', ...f, url, page: isWeb(f.page) ? f.page : tab.url });
      }
    }
    return items;
  });
  badge(tabId);
}

async function badge(tabId) {
  const items = (await store.get(tabKey(tabId)))[tabKey(tabId)] || [];
  const n = items.filter((i) => (i.kind === 'video' || i.kind === 'audio') && !i.hidden).length;
  chrome.action.setBadgeBackgroundColor({ color: '#0b6e4f' });
  chrome.action.setBadgeTextColor({ color: '#ffffff' });
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

// Runs inside the page: must not use anything from outside its own body.
function scanPage(extPattern) {
  const out = new Map();
  const add = (url, from, extra = {}) => {
    try {
      const abs = new URL(url, document.baseURI).href;
      if (/^https?:/.test(abs) && !out.has(abs)) out.set(abs, { url: abs, from, ...extra });
    } catch { /* not an address */ }
  };
  for (const el of document.querySelectorAll('video, audio')) {
    const tag = el.localName;
    for (const s of [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map((x) => x.src)]) {
      if (s) add(s, tag, { width: el.videoWidth || 0, height: el.videoHeight || 0 });
    }
  }
  for (const m of document.querySelectorAll('meta[property^="og:video"], meta[name="twitter:player:stream"]')) add(m.content, 'meta');
  for (const i of document.images) {
    if (i.naturalWidth >= 200 && i.naturalHeight >= 150) add(i.currentSrc || i.src, 'img', { width: i.naturalWidth, height: i.naturalHeight });
  }
  const fileRe = new RegExp(`\\.(${extPattern})$`, 'i');
  for (const a of document.links) {
    if (fileRe.test(a.pathname) || (a.hasAttribute('download') && /^https?:/.test(a.href))) add(a.href, 'link');
  }
  // Many players keep the address of the full video in the page's own data.
  let budget = 8e6;
  for (const s of document.scripts) {
    if (s.src || budget <= 0) continue;
    const text = s.textContent.slice(0, budget);
    budget -= text.length;
    const plain = text.replace(/\\u002[fF]/g, '/').replace(/\\u0026/g, '&').replace(/\\u0025/g, '%').replace(/\\+\//g, '/').replace(/&amp;/g, '&');
    for (const m of plain.matchAll(/https?:\/\/[^\s"'<>\\]+?\.(?:mp4|webm|m3u8|mpd|mp3|m4a)(?:\?[^\s"'<>\\]*)?(?=["'<\s\\])/g)) add(m[0], 'script');
  }
  return [...out.values()].slice(0, 400);
}

async function scan(tabId, extPattern) {
  const tab = await chrome.tabs.get(tabId);
  if (!isWeb(tab.url)) return;
  const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scanPage, args: [extPattern] }).catch(() => []);
  const found = [];
  for (const f of frames) {
    for (const r of f.result || []) {
      let c = classify(r.url);
      if (!c && r.from === 'video') c = extOf(r.url) ? null : { kind: 'video', ext: 'mp4' };
      if (!c && r.from === 'audio') c = { kind: 'audio', ext: 'mp3' };
      if (!c && r.from === 'img') c = { kind: 'image', ext: '' };
      if (!c && r.from === 'link') c = { kind: 'file', ext: '' };
      if (c) found.push({ url: r.url, ...c, size: 0, width: r.width, height: r.height });
    }
  }
  await addItems(tabId, found);
}

// ---------- Offscreen page: does the long work the worker cannot stay awake for ----------
let creating;
async function offscreen(msg) {
  if (!(await chrome.offscreen.hasDocument())) {
    creating ||= chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['BLOBS'],
      justification: 'Joins the parts of a video into one file and hands it to the downloads manager.',
    }).finally(() => { creating = null; });
    await creating;
  }
  return chrome.runtime.sendMessage({ to: 'offscreen', ...msg });
}

// Media servers commonly answer only when the request names the page the media is on.
// Limited to requests this extension itself makes.
async function setReferer(id, page, host) {
  const rule = isWeb(page) && {
    id, priority: id,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'referer', operation: 'set', value: new URL(page).origin + '/' },
        { header: 'origin', operation: 'set', value: new URL(page).origin },
      ],
    },
    condition: { initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'], ...(host && { requestDomains: [host] }) },
  };
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id], addRules: rule ? [rule] : [] });
}

// Finds the qualities a stream offers. One at a time, since each sets the referer rule.
let probing = Promise.resolve();
function probe(tabId, item) {
  const run = probing.then(async () => {
    await setReferer(2, item.page, new URL(item.url).hostname);
    const info = await offscreen({ type: 'probe', item });
    await update(tabKey(tabId), [], (items) => {
      const it = items.find((i) => i.url === item.url);
      if (it) it.info = info;
      // A master playlist already lists these, so showing them again would be a duplicate.
      for (const i of items) if (info?.children?.includes(i.url)) i.hidden = true;
      return items;
    });
    badge(tabId);
  });
  probing = run.catch((e) => console.warn('probe', e));
  return run;
}

// ---------- Jobs ----------
const jobs = (fn) => update('jobs', [], fn);
const patchJob = (id, patch) => jobs((list) => {
  const j = list.find((x) => x.id === id);
  if (j && !['done', 'error'].includes(j.state)) Object.assign(j, patch);
  return list;
});

async function enqueue(item, choice) {
  const job = { id: crypto.randomUUID(), item, choice, name: fileName(item), state: 'queued', progress: 0 };
  await jobs((list) => [...list.filter((j) => j.state !== 'done'), job]);
  pump();
}
async function pump() {
  let next;
  await jobs((list) => {
    if (list.some((j) => ['running', 'saving'].includes(j.state))) return undefined;
    next = list.find((j) => j.state === 'queued');
    if (next) next.state = 'running';
    return list;
  });
  if (!next) return;
  try {
    await setReferer(1, next.item.page);
    await offscreen({ type: 'run', job: next });
  } catch (e) {
    await patchJob(next.id, { state: 'error', error: 'Could not start this download. Try again.' });
    console.warn(e);
    pump();
  }
}

async function direct(item) {
  if (isUnsupported(item.url)) throw new Error('Namao does not download from YouTube.');
  const id = await chrome.downloads.download({ url: item.url, filename: fileName(item), conflictAction: 'uniquify' });
  await update('direct', {}, (m) => ({ ...m, [id]: item }));
}

chrome.downloads.onChanged.addListener(async (d) => {
  const state = d.state?.current;
  if (!state || state === 'in_progress') return;
  await chain;
  const s = await store.get(['direct', 'jobs']);

  const job = s.jobs?.find((j) => j.downloadId === d.id);
  if (job) {
    await patchJob(job.id, state === 'complete' ? { state: 'done' }
      : { state: 'error', error: d.error?.current === 'USER_CANCELED' ? 'Canceled.' : 'Chrome could not save the file. Check free disk space.' });
    await offscreen({ type: 'cleanup', id: job.id });
    pump();
    return;
  }

  const item = s.direct?.[d.id];
  if (!item) return;
  await update('direct', {}, (m) => { delete m[d.id]; return m; });
  const [dl] = await chrome.downloads.search({ id: d.id });
  const gotPage = state === 'complete' && /text\/html/.test(dl?.mime || '') && !/html?/.test(item.ext);
  const refused = state === 'interrupted' && /^SERVER_/.test(d.error?.current || '');
  if (!gotPage && !refused) return;
  // The server wanted to know the page: fetch it with that, instead of leaving a broken file behind.
  if (gotPage) await chrome.downloads.removeFile(d.id).catch(() => {});
  await chrome.downloads.erase({ id: d.id });
  enqueue(item, null);
});

const handlers = {
  scan: (m) => scan(m.tabId, m.extPattern),
  probe: (m) => probe(m.tabId, m.item),
  download: (m) => (m.item.stream ? enqueue(m.item, m.choice) : direct(m.item)),
  retry: async (m) => {
    await jobs((list) => list.map((j) => (j.id === m.id ? { ...j, state: 'queued', progress: 0, error: '' } : j)));
    pump();
  },
  cancel: async (m) => {
    const j = (await store.get('jobs')).jobs?.find((x) => x.id === m.id);
    if (j?.downloadId && j.state === 'saving') await chrome.downloads.cancel(j.downloadId).catch(() => {});
    if (j && ['running', 'saving'].includes(j.state)) await offscreen({ type: 'cancel', id: m.id });
    await jobs((list) => list.filter((x) => x.id !== m.id));
    pump();
  },
  // From the offscreen page
  progress: (m) => patchJob(m.id, { progress: m.progress }),
  failed: async (m) => { await patchJob(m.id, { state: 'error', error: m.error }); pump(); },
  ready: async (m) => {
    const j = (await store.get('jobs')).jobs?.find((x) => x.id === m.id);
    if (!j) return offscreen({ type: 'cleanup', id: m.id });
    const downloadId = await chrome.downloads.download({ url: m.url, filename: fileName(j.item, m.ext), conflictAction: 'uniquify' });
    await patchJob(m.id, { state: 'saving', progress: 1, downloadId, name: fileName(j.item, m.ext) });
    // A small file can be finished before the id was stored.
    const [dl] = await chrome.downloads.search({ id: downloadId });
    if (dl?.state === 'complete') {
      await patchJob(m.id, { state: 'done' });
      await offscreen({ type: 'cleanup', id: m.id });
      pump();
    }
  },
};
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.to !== 'background' || sender.id !== chrome.runtime.id || !handlers[m.type]) return;
  Promise.resolve(handlers[m.type](m)).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
  return true;
});
