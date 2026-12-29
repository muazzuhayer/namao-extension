import { EXT, classify, displayName, formatSize, isUnsupported, isWeb } from './common.js';

const $ = (id) => document.getElementById(id);
const FILTERS = [['video', 'Video'], ['audio', 'Audio'], ['image', 'Images'], ['file', 'Files']];
const ICONS = {
  video: 'M8 5v14l11-7z',
  audio: 'M12 3v10.6A4 4 0 1 0 14 17V7h4V3z',
  image: 'M4 5h16v14H4zM6 17h12l-4-6-3 4-2-2z',
  file: 'M6 3h8l4 4v14H6zM13 4v4h4z',
};
const send = (type, data) => chrome.runtime.sendMessage({ to: 'background', type, ...data });

// ?tab= lets the page be opened on its own for testing.
const forced = Number(new URLSearchParams(location.search).get('tab'));
const tab = forced ? await chrome.tabs.get(forced) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const key = `tab:${tab.id}`;
let items = [];
let jobs = [];
let filter = null;
let scanning = true;
const started = new Set();
const chosen = new Map();
const probed = new Set();

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter((c) => c != null));
  return e;
}
function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '20'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svg.namespaceURI, 'path');
  p.setAttribute('d', ICONS[kind]); p.setAttribute('fill', 'currentColor'); p.setAttribute('fill-rule', 'evenodd');
  svg.append(p);
  return svg;
}
function say(text, error = false) { $('status').textContent = text; $('status').classList.toggle('error', error); }

async function download(item, choice) {
  started.add(item.url);
  render();
  const r = await send('download', { item, choice });
  if (!r?.ok) { started.delete(item.url); say(r?.error || 'The download did not start. Try again.', true); render(); }
}

const time = (s) => {
  s = Math.round(s);
  const p = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
};

function row(item) {
  const { info } = item;
  const thumb = el('div', { className: 'thumb' });
  if (item.kind === 'image') {
    const img = el('img', { src: item.url, alt: '', loading: 'lazy' });
    img.onerror = () => img.replaceWith(icon('image'));
    thumb.append(img);
  } else thumb.append(icon(item.kind));

  const meta = [
    item.stream ? 'Stream' : (item.ext || 'file').toUpperCase(),
    item.height > 0 && (item.kind === 'video' ? `${item.height}p` : `${item.width}×${item.height}`),
    info?.duration && time(info.duration),
    formatSize(item.size),
    item.kind !== 'image' && new URL(item.url).hostname,
  ].filter(Boolean).join(' · ');
  const name = displayName(item);
  const text = el('div', { className: 'text' },
    el('div', { className: 'name', textContent: name, title: name }),
    el('div', { className: info?.error ? 'meta error' : 'meta', textContent: info?.error || meta }));

  const actions = el('div', { className: 'actions' });
  if (!info?.error) {
    if (item.stream && info) {
      const select = el('select', { ariaLabel: `Quality for ${name}` });
      const options = info.qualities?.length ? info.qualities.map((h) => [String(h), `${h}p`]) : [['', 'Best']];
      for (const [value, label] of [...options, ['audio', 'Audio only']]) select.append(new Option(label, value));
      select.value = chosen.get(item.url) ?? options[0][0];
      select.onchange = () => { chosen.set(item.url, select.value); started.delete(item.url); render(); };
      select.dataset.id = 'q' + item.url;
      actions.append(select);
    }
    const isStarted = started.has(item.url);
    const waiting = item.stream && !info;
    const b = el('button', {
      className: 'button', type: 'button', disabled: isStarted || waiting,
      textContent: isStarted ? 'Started' : waiting ? 'Checking…' : 'Download', ariaLabel: `Download ${name}`,
      onclick: () => download(item, chosen.get(item.url) ?? String(info?.qualities?.[0] ?? '')),
    });
    b.dataset.id = 'd' + item.url;
    actions.append(b);
  }
  return el('div', { className: 'row' }, thumb, text, actions);
}

function empty(title, body) {
  return el('div', { className: 'empty' }, el('strong', { textContent: title }), body);
}

function render() {
  const shown = items.filter((i) => !i.hidden);
  const by = Object.fromEntries(FILTERS.map(([k]) => [k, shown.filter((i) => i.kind === k)]));
  const current = filter || FILTERS.map(([k]) => k).find((k) => by[k].length) || 'video';
  const focus = document.activeElement?.dataset?.id;
  const scroll = $('list').scrollTop;

  $('filters').replaceChildren(...FILTERS.map(([k, label]) => {
    const b = el('button', { type: 'button', ariaPressed: String(k === current), onclick: () => { filter = k; render(); $('list').scrollTop = 0; } },
      label + ' ', el('span', { textContent: by[k].length }));
    b.dataset.id = 'f' + k;
    return b;
  }));

  // What can be saved comes first.
  const list = by[current].toSorted((x, y) => !!x.info?.error - !!y.info?.error);
  let body;
  if (!isWeb(tab.url)) body = [empty('Nothing to download here', 'Open a website, then open Namao again.')];
  else if (isUnsupported(tab.url)) body = [empty('YouTube is not supported', 'Chrome Web Store rules and YouTube’s terms do not allow it.')];
  else if (list.length) body = list.map(row);
  else if (scanning) body = [empty('Looking for files…', '')];
  else if (current === 'video' || current === 'audio') body = [empty(`No ${current} found yet`, 'Start playing it on the page. It will appear here.')];
  else body = [empty(current === 'image' ? 'No images found' : 'No files found', 'Try another type above, or paste a link below.')];

  if ((current === 'image' || current === 'file') && list.length > 1) {
    const rest = list.filter((i) => !started.has(i.url));
    const all = el('button', {
      className: 'button quiet', type: 'button', disabled: !rest.length, textContent: rest.length ? `Download all ${rest.length}` : 'All started',
      onclick: async () => { for (const i of rest) await download(i); },
    });
    all.dataset.id = 'all';
    body.unshift(el('div', { className: 'all' }, el('span', { textContent: `${list.length} found` }), all));
  }
  $('list').replaceChildren(...body);
  $('list').scrollTop = scroll;

  $('jobs').hidden = !jobs.length;
  $('jobs').replaceChildren(...jobs.map(jobRow));
  if (focus) [...document.querySelectorAll('[data-id]')].find((e) => e.dataset.id === focus)?.focus();

  if (current === 'video') for (const i of by.video) {
    if (i.stream && !i.info && !probed.has(i.url)) { probed.add(i.url); send('probe', { tabId: tab.id, item: i }); }
  }
}

function jobRow(j) {
  const percent = `${Math.floor(j.progress * 100)}%`;
  const text = { queued: 'Waiting for the download before it', running: `Downloading ${percent}`, saving: 'Saving to your Downloads folder', done: 'Saved to your Downloads folder', error: j.error }[j.state];
  const actions = el('div', { className: 'actions' });
  const button = (label, type) => {
    const b = el('button', { className: 'button quiet', type: 'button', textContent: label, ariaLabel: `${label} ${j.name}`, onclick: () => { started.delete(j.item.url); send(type, { id: j.id }); } });
    b.dataset.id = type + j.id;
    actions.append(b);
  };
  if (j.state === 'error') button('Retry', 'retry');
  button(['done', 'error'].includes(j.state) ? 'Dismiss' : 'Cancel', 'cancel');
  const r = el('div', { className: 'job' },
    el('div', { className: 'text' }, el('div', { className: 'name', textContent: j.name, title: j.name }), el('div', { className: j.state === 'error' ? 'meta error' : 'meta', textContent: text })),
    actions);
  if (j.state === 'running') r.append(el('progress', { max: 1, value: j.progress, ariaLabel: `Progress of ${j.name}` }));
  return r;
}

$('paste').onsubmit = async (e) => {
  e.preventDefault();
  const url = $('link').value.trim();
  if (!isWeb(url)) return say('Enter a link that starts with https://', true);
  if (isUnsupported(url)) return say('YouTube links are not supported.', true);
  const c = classify(url);
  if (!c) return say('That link is a web page, not a file. Open the page and use Namao there.', true);
  const r = await send('download', { item: { url, title: '', page: url, size: 0, ...c }, choice: '' });
  say(r?.ok ? 'Download started.' : r?.error || 'The download did not start. Try again.', !r?.ok);
  if (r?.ok) $('link').value = '';
};

chrome.storage.session.onChanged.addListener((c) => {
  if (c[key]) items = c[key].newValue || [];
  if (c.jobs) jobs = c.jobs.newValue || [];
  if (c[key] || c.jobs) render();
});

$('site').textContent = isWeb(tab.url) ? new URL(tab.url).hostname : '';
({ [key]: items = [], jobs = [] } = await chrome.storage.session.get([key, 'jobs']));
render();
if (isWeb(tab.url) && !isUnsupported(tab.url)) {
  await send('scan', { tabId: tab.id, extPattern: Object.values(EXT).flat().concat('m3u8', 'mpd').join('|') });
}
scanning = false;
render();
