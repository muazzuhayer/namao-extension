import { Input, Output, Conversion, UrlSource, BlobSource, StreamTarget, Mp4OutputFormat, WebMOutputFormat, ALL_FORMATS, HLS_FORMATS } from './lib/media.js';
import { classify } from './common.js';
import { parseHls, parseDash, UserError, PROTECTED, LIVE } from './streams.js';

const tell = (type, data) => chrome.runtime.sendMessage({ to: 'background', type, ...data });
const running = new Map(); // job id -> { abort, files, url }

async function get(url, { signal, range } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'include', signal, headers: range ? { Range: `bytes=${range}` } : {} });
      if (res.ok) return res;
      const e = new UserError(
        res.status === 401 || res.status === 403 ? 'The site refused this download. Reload the page, play the video and try again.'
          : res.status === 404 || res.status === 410 ? 'The link has expired. Reload the page and try again.'
            : `The site answered with an error (${res.status}). Try again later.`);
      e.final = res.status < 500 && res.status !== 429;
      throw e;
    } catch (e) {
      if (signal?.aborted || e.final || attempt >= 3) {
        throw e instanceof UserError || signal?.aborted ? e : new UserError('The connection was lost. Check your internet and try again.');
      }
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
}
const getText = async (url, signal) => { const r = await get(url, { signal }); return { text: await r.text(), url: r.url || url }; };

// ---------- Qualities ----------
async function probe(item) {
  try {
    const { text, url } = await getText(item.url, AbortSignal.timeout(15000));
    if (item.stream === 'hls') {
      const p = parseHls(text, url);
      if (p.isProtected) return { error: PROTECTED };
      if (!p.master) return p.live ? { error: LIVE } : { duration: p.duration, qualities: [] };
      return { children: p.children, qualities: heights(p.variants.filter((v) => !v.audioOnly)) };
    }
    const p = parseDash(text, url);
    if (p.isProtected) return { error: PROTECTED };
    if (p.live) return { error: LIVE };
    return { duration: p.duration, qualities: heights(p.reps.filter((r) => r.kind === 'video')) };
  } catch (e) {
    return { error: e instanceof UserError ? e.message : 'This stream could not be read.' };
  }
}
const heights = (list) => [...new Set(list.map((v) => v.height).filter(Boolean))].sort((a, b) => b - a);
const pick = (list, height) => {
  const best = [...list].sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return best.find((v) => v.height === height) || best[0];
};

// ---------- Files on disk (origin private file system) ----------
const root = () => navigator.storage.getDirectory();
async function newFile(job, ctx) {
  const name = `${job.id}-${ctx.files.length}`;
  const handle = await (await root()).getFileHandle(name, { create: true });
  ctx.files.push(name);
  return handle;
}
async function cleanup(id) {
  const ctx = running.get(id);
  running.delete(id);
  if (!ctx) return;
  if (ctx.url) URL.revokeObjectURL(ctx.url);
  const dir = await root();
  for (const f of ctx.files) await dir.removeEntry(f).catch(() => {});
}

/** Downloads the parts four at a time and writes them in order. */
async function saveParts(parts, handle, signal, onPart) {
  const out = await handle.createWritable();
  try {
    const waiting = [];
    let next = 0;
    const start = () => {
      const p = get(parts[next].url, { signal, range: parts[next].range }).then((r) => r.arrayBuffer());
      p.catch(() => {}); // reported when its turn comes
      waiting.push(p);
      next++;
    };
    while (next < parts.length && waiting.length < 4) start();
    while (waiting.length) {
      await out.write(await waiting.shift());
      onPart();
      if (next < parts.length) start();
    }
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
}
async function saveWhole(url, handle, signal, onProgress, check) {
  const res = await get(url, { signal });
  check?.(res);
  const total = Number(res.headers.get('content-length')) || 0;
  let done = 0;
  const count = new TransformStream({ transform(c, ctl) { done += c.byteLength; if (total) onProgress(Math.min(1, done / total)); ctl.enqueue(c); } });
  await res.body.pipeThrough(count).pipeTo(await handle.createWritable(), { signal });
  return res;
}

// ---------- Jobs ----------
async function run(job) {
  const ctx = { abort: new AbortController(), files: [], url: null };
  running.set(job.id, ctx);
  let last = 0;
  const progress = (p) => {
    if (Date.now() - last < 400) return;
    last = Date.now();
    tell('progress', { id: job.id, progress: p }).catch(() => {});
  };
  try {
    const make = { hls: runHls, dash: runDash }[job.item.stream] || runDirect;
    const { handle, ext } = await make(job, ctx, progress);
    ctx.abort.signal.throwIfAborted();
    ctx.url = URL.createObjectURL(await handle.getFile());
    const r = await tell('ready', { id: job.id, url: ctx.url, ext });
    if (r && !r.ok) throw new UserError('Chrome could not save the file.');
  } catch (e) {
    const aborted = ctx.abort.signal.aborted;
    await cleanup(job.id);
    if (aborted) return;
    console.warn(e);
    const error = e instanceof UserError ? e.message
      : e.name === 'QuotaExceededError' ? 'Not enough free disk space for this video.'
        : 'This video could not be put together. Its format may not be supported.';
    tell('failed', { id: job.id, error });
  }
}

async function runDirect(job, ctx, progress) {
  const handle = await newFile(job, ctx);
  const res = await saveWhole(job.item.url, handle, ctx.abort.signal, progress, (r) => {
    if (/text\/html/.test(r.headers.get('content-type') || '')) throw new UserError('The site returned a web page instead of the file.');
  });
  return { handle, ext: classify(job.item.url, res.headers.get('content-type') || '')?.ext || job.item.ext };
}

async function runHls(job, ctx, progress) {
  const signal = ctx.abort.signal;
  const audioOnly = job.choice === 'audio';
  const first = await getText(job.item.url, signal);
  const p = parseHls(first.text, first.url);
  if (p.isProtected) throw new UserError(PROTECTED);
  let urls = [first.url];
  if (p.master) {
    const v = pick(p.variants, Number(job.choice));
    if (!v) throw new UserError('This playlist lists no video.');
    urls = v.audioUrl && v.audioUrl !== v.url ? (audioOnly ? [v.audioUrl] : [v.url, v.audioUrl]) : [v.url];
  }
  const inputs = [];
  try {
    for (const url of urls) {
      const media = url === first.url ? first : await getText(url, signal);
      const info = parseHls(media.text, media.url);
      if (info.isProtected) throw new UserError(PROTECTED);
      if (info.live) throw new UserError(LIVE);
      inputs.push(new Input({
        formats: HLS_FORMATS,
        formatOptions: { hls: { offsetTimestampsByDateTime: false } },
        source: new UrlSource(media.url, {
          fetchFn: (u, init) => fetch(u, { ...init, credentials: 'include' }),
          getRetryDelay: (n) => (signal.aborted || n >= 4 ? null : 0.5 * 2 ** n),
          parallelism: 4,
        }),
      }));
    }
    return await join(job, ctx, inputs, audioOnly, progress);
  } finally {
    inputs.forEach((i) => i.dispose());
  }
}

async function runDash(job, ctx, progress) {
  const signal = ctx.abort.signal;
  const { text, url } = await getText(job.item.url, signal);
  const p = parseDash(text, url);
  if (p.isProtected) throw new UserError(PROTECTED);
  if (p.live) throw new UserError(LIVE);
  if (p.multi) throw new UserError('This video is split into several programmes, which is not supported yet.');
  const audioOnly = job.choice === 'audio';
  const audio = pick(p.reps.filter((r) => r.kind === 'audio'));
  const video = audioOnly && audio ? null : pick(p.reps.filter((r) => r.kind === 'video'), Number(job.choice));
  const reps = [video, audio].filter(Boolean);
  if (!reps.length) throw new UserError('This description lists no video.');
  const totalParts = reps.reduce((s, r) => s + r.parts.length, 0);
  let done = 0;
  const inputs = [];
  try {
    for (const rep of reps) {
      const handle = await newFile(job, ctx);
      if (rep.parts.length === 1 && !rep.parts[0].range) {
        await saveWhole(rep.parts[0].url, handle, signal, (x) => progress(0.9 * (done + x) / totalParts));
        done++;
      } else {
        await saveParts(rep.parts, handle, signal, () => progress(0.9 * (++done / totalParts)));
      }
      inputs.push(new Input({ formats: ALL_FORMATS, source: new BlobSource(await handle.getFile()) }));
    }
    return await join(job, ctx, inputs, audioOnly, (x) => progress(0.9 + 0.1 * x));
  } finally {
    inputs.forEach((i) => i.dispose());
  }
}

/** Copies the best video and audio track into one file, without re-encoding. */
async function join(job, ctx, inputs, audioOnly, progress) {
  let video = null;
  let audio = null;
  for (const input of inputs) {
    if (!audioOnly) video ||= await input.getPrimaryVideoTrack();
  }
  // The separate audio file, when there is one, comes last.
  for (const input of [...inputs].reverse()) audio ||= await input.getPrimaryAudioTrack();
  const tracks = [video, audio].filter(Boolean);
  if (!tracks.length) throw new UserError(audioOnly ? 'This video has no sound.' : 'No video was found in this stream.');

  const webm = (!video || ['vp8', 'vp9', 'av1'].includes(await video.getCodec()))
    && (!audio || ['opus', 'vorbis'].includes(await audio.getCodec()));
  const handle = await newFile(job, ctx);
  const writable = await handle.createWritable();
  const output = new Output({
    format: webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(writable, { chunked: true }),
  });
  // One shared start, so sound and picture stay in step.
  const start = Math.min(...await Promise.all(tracks.map((t) => t.getFirstTimestamp())));
  const used = inputs.filter((i) => tracks.some((t) => t.input === i));
  const conversions = [];
  for (const input of used) {
    const keep = (t) => ({ discard: !tracks.includes(t) });
    const c = await Conversion.init({
      input, output, composable: true, tracks: 'all', trim: { start }, copy: { mode: 'forced' },
      video: keep, audio: keep, showWarnings: false,
    });
    conversions.push(c);
  }
  if (conversions.reduce((n, c) => n + c.utilizedTracks.length, 0) !== tracks.length) {
    await output.cancel().catch(() => {});
    throw new UserError('The format of this video is not supported.');
  }
  const part = conversions.map(() => 0);
  conversions.forEach((c, i) => {
    c.onProgress = (x) => { part[i] = x; progress(part.reduce((a, b) => a + b, 0) / part.length); };
  });
  const stop = () => conversions.forEach((c) => c.cancel().catch(() => {}));
  ctx.abort.signal.addEventListener('abort', stop);
  try {
    ctx.abort.signal.throwIfAborted();
    await output.start();
    await Promise.all(conversions.map((c) => c.execute()));
    ctx.abort.signal.throwIfAborted();
    await output.finalize();
  } catch (e) {
    stop();
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    ctx.abort.signal.removeEventListener('abort', stop);
  }
  return { handle, ext: webm ? 'webm' : video ? 'mp4' : 'm4a' };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.to !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  if (m.type === 'probe') { probe(m.item).then(reply); return true; }
  if (m.type === 'run') { run(m.job); reply(true); return; }
  if (m.type === 'cancel' && !running.get(m.id)?.url) {
    // run() removes the files itself once it has let go of them.
    running.get(m.id)?.abort.abort();
    reply(true);
    return;
  }
  if (m.type === 'cancel' || m.type === 'cleanup') { cleanup(m.id).then(() => reply(true)); return true; }
});

// Files left by a browser that closed in the middle of a download.
(async () => { for await (const name of (await root()).keys()) if (![...running.values()].some((c) => c.files.includes(name))) await (await root()).removeEntry(name).catch(() => {}); })();
