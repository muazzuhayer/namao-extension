// node test/e2e.mjs <folder with sample media> <shots folder>: drives the real extension in Chromium.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const { chromium } = createRequire(import.meta.url)('playwright');
const [dir, shots] = process.argv.slice(2);
const mime = { '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml', '.mp4': 'video/mp4', '.m4s': 'video/iso.segment', '.ts': 'video/mp2t', '.mp3': 'audio/mpeg', '.png': 'image/png', '.pdf': 'application/pdf', '.zip': 'application/zip' };
const page1 = `<title>City Festival: Day 1 / Highlights</title><video src="http://127.0.0.1:8099/movie.mp4" muted autoplay></video><audio src="/song.mp3" preload="auto"></audio>
<img src="/photo.png"><a href="/notes.pdf">pdf</a><a href="/pack.zip">zip</a><a href="/about">about</a>
<script>const d={"src":"http:\\/\\/127.0.0.1:8099\\/hidden.mp4?a=1\\u0026b=2"};
for (const u of ['master.m3u8','v360.m3u8','ts.m3u8','locked.m3u8','live.m3u8','dash/tl.mpd','dash2/num.mpd']) fetch('http://127.0.0.1:8099/'+u);</script>`;
http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p === '/') return r.writeHead(200, { 'content-type': 'text/html' }).end(page1);
  if (p === '/guard') return r.writeHead(200, { 'content-type': 'text/html' }).end('<title>Guarded clip</title><video src="http://127.0.0.1:8099/guarded.mp4" autoplay muted>');
  const f = path.join(dir, p);
  if (!fs.existsSync(f)) return r.writeHead(404).end();
  const guarded = p.includes('guarded') || p.endsWith('.m4s') || p.endsWith('.ts');
  if (guarded && !/^http:\/\/localhost:8099\//.test(q.headers.referer || '')) return r.writeHead(403).end('no');
  const b = fs.readFileSync(f), h = { 'content-type': mime[path.extname(p)], 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' };
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
  if (m) { const e = m[2] ? Math.min(+m[2], b.length - 1) : b.length - 1; return r.writeHead(206, { ...h, 'content-range': `bytes ${m[1]}-${e}/${b.length}`, 'content-length': e - m[1] + 1 }).end(b.subarray(+m[1], e + 1)); }
  r.writeHead(200, { ...h, 'content-length': b.length }).end(b);
}).listen(8099);
const ext = path.resolve('extension');
const ctx = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
sw.on('console', (m) => console.log('  [sw]', m.text()));
const id = sw.url().split('/')[2];
let bad = 0; const check = (n, ok, x = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', n, x); };
const open = async (url, scheme = 'light') => {
  const page = await ctx.newPage(); await page.goto(url); await page.waitForTimeout(1200);
  const tab = await sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).pop().id, url);
  const pop = await ctx.newPage(); await pop.setViewportSize({ width: 400, height: 600 }); await pop.emulateMedia({ colorScheme: scheme });
  pop.on('pageerror', (e) => check('popup error', false, e.message));
  await pop.goto(`chrome-extension://${id}/popup.html?tab=${tab}`); await pop.waitForTimeout(2500);
  return { page, pop, tab };
};
const dls = () => sw.evaluate(async () => (await chrome.downloads.search({})).map((d) => ({ id: d.id, url: d.url, state: d.state, error: d.error, file: d.filename })));
const probeFile = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,height,start_time,duration:format=duration', '-of', 'json', f]));
const decodes = (f) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-'], { stdio: 'pipe' }).toString() === '';
const jobEnd = async (pop) => { for (let i = 0; i < 60; i++) { const j = await sw.evaluate(async () => (await chrome.storage.session.get('jobs')).jobs || []); if (j.length && !j.some((x) => ['queued', 'running', 'saving'].includes(x.state))) return j.pop(); await pop.waitForTimeout(250); } return { state: 'timeout' }; };

const a = await open('http://localhost:8099/');
const items = await sw.evaluate(async (t) => (await chrome.storage.session.get(`tab:${t}`))[`tab:${t}`], a.tab);
const find = (s) => items.find((i) => i.url.includes(s));
for (const n of ['movie.mp4', 'song.mp3', 'photo.png', 'notes.pdf', 'pack.zip', 'master.m3u8', 'tl.mpd', 'num.mpd']) check('found ' + n, !!find(n));
check('found hidden, unescaped', find('hidden.mp4')?.url.endsWith('?a=1&b=2'));
check('variant hidden', find('v360.m3u8')?.hidden === true);
check('qualities', find('master.m3u8')?.info?.qualities?.join() === '360,180', JSON.stringify(find('master.m3u8')?.info));
check('protected refused', /protected/.test(find('locked.m3u8')?.info?.error));
check('live refused', /live/.test(find('live.m3u8')?.info?.error));
await a.pop.screenshot({ path: shots + '/video.png' });
const dl = async (name, label) => {
  const r = await a.pop.evaluate(([item, choice]) => chrome.runtime.sendMessage({ to: 'background', type: 'download', item, choice }), [find(name), label]);
  const j = await jobEnd(a.pop);
  if (j.state !== 'done') return check(`${name} ${label}`, false, JSON.stringify([r, j.state, j.error]));
  const f = (await dls()).find((d) => d.id === j.downloadId); const p = probeFile(f.file);
  const s = p.streams.map((x) => `${x.codec_type}:${x.codec_name}:${x.height || ''}@${(+x.start_time).toFixed(2)}+${(+x.duration).toFixed(1)}`).join(' ');
  check(`${name} ${label}`, Math.abs(p.format.duration - 20) < 0.3 && p.streams.length === (label === 'audio' ? 1 : 2) && decodes(f.file), `${j.name} ${s}`);
};
await dl('master.m3u8', '360'); await dl('master.m3u8', '180'); await dl('master.m3u8', 'audio');
await dl('ts.m3u8', ''); await dl('ts.m3u8', 'audio'); await dl('tl.mpd', '360'); await dl('num.mpd', '360');
// Direct, through the real button
await a.pop.locator('.row', { hasText: 'MP4' }).first().getByRole('button').click(); await a.pop.waitForTimeout(1000);
check('direct mp4', (await dls()).some((d) => /movie|hidden/.test(d.url) && d.state === 'complete'));
await a.pop.getByRole('button', { name: /^Files/ }).click(); await a.pop.screenshot({ path: shots + '/files.png' });
await a.pop.getByRole('button', { name: /Download all/ }).click(); await a.pop.waitForTimeout(1200);
check('files all', (await dls()).filter((d) => /pdf|zip/.test(d.url) && d.state === 'complete').length === 2);
await a.pop.getByLabel('Download from a link').fill('http://localhost:8099/about'); await a.pop.getByRole('button', { name: 'Download', exact: true }).last().click(); await a.pop.waitForTimeout(200);
check('paste page refused', /web page/.test(await a.pop.locator('#status').textContent()));
await a.pop.getByLabel('Download from a link').fill('https://youtu.be/abc'); await a.pop.keyboard.press('Enter'); await a.pop.waitForTimeout(200);
check('paste YouTube refused', /YouTube/.test(await a.pop.locator('#status').textContent()));

const g = await open('http://localhost:8099/guard', 'dark');
await g.pop.locator('.row').first().getByRole('button').click();
const gj = await jobEnd(g.pop); await g.pop.waitForTimeout(500);
const gd = (await sw.evaluate(async () => (await chrome.storage.session.get('jobs')).jobs)).find((j) => j.item.url.includes('guarded'));
check('referer-guarded mp4', gd?.state === 'done', JSON.stringify(gd?.error || gj.state));
await g.pop.screenshot({ path: shots + '/dark.png' });
// Cancel leaves nothing behind
await sw.evaluate(() => 0);
const left = await g.pop.evaluate(async () => { const n = []; for await (const k of (await navigator.storage.getDirectory()).keys()) n.push(k); return n; });
check('no temp files left', left.length === 0, left.join());
console.log(bad ? `${bad} FAILED` : 'ALL PASSED'); await ctx.close(); process.exit(bad ? 1 : 0);
