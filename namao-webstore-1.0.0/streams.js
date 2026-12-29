// Reads HLS (.m3u8) and DASH (.mpd) descriptions. No network access here.

/** An error whose message is written for the user. */
export class UserError extends Error {}
export const PROTECTED = 'This video is protected (encrypted), so it cannot be saved.';
export const LIVE = 'This is a live stream. Try again after the broadcast has ended.';

const attrs = (line) => Object.fromEntries(
  [...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map((m) => [m[1], m[2].replace(/^"|"$/g, '')]));

export function parseHls(text, base) {
  text = text.replace(/^\uFEFF/, '');
  if (!text.startsWith('#EXTM3U')) throw new UserError('The site did not return a video playlist.');
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const abs = (u) => new URL(u, base).href;
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const isProtected = lines.some((l) => /^#EXT-X-(SESSION-)?KEY:/.test(l) && attrs(l).METHOD !== 'NONE');
  if (!isMaster) {
    const duration = lines.reduce((s, l) => s + (l.startsWith('#EXTINF:') ? parseFloat(l.slice(8)) || 0 : 0), 0);
    const ended = lines.includes('#EXT-X-ENDLIST') || lines.some((l) => /^#EXT-X-PLAYLIST-TYPE:\s*VOD/.test(l));
    return { master: false, isProtected, live: !ended, duration };
  }
  const audio = lines.filter((l) => l.startsWith('#EXT-X-MEDIA:')).map(attrs).filter((a) => a.TYPE === 'AUDIO');
  const variants = [];
  lines.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF:')) return;
    const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
    if (!uri) return;
    const a = attrs(l);
    const group = audio.filter((x) => x['GROUP-ID'] === a.AUDIO);
    const track = group.find((x) => x.DEFAULT === 'YES') || group[0];
    const codecs = a.CODECS || '';
    variants.push({
      url: abs(uri), bandwidth: Number(a.BANDWIDTH) || 0,
      height: Number(a.RESOLUTION?.split('x')[1]) || 0,
      audioUrl: track?.URI ? abs(track.URI) : null,
      audioOnly: !a.RESOLUTION && !!codecs && !/avc|hvc|hev|vp0?9|vp8|av01|dvh/.test(codecs),
    });
  });
  const children = [...variants.map((v) => v.url), ...audio.filter((a) => a.URI).map((a) => abs(a.URI))];
  return { master: true, isProtected, variants, children };
}

const seconds = (iso) => {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(iso || '');
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
};
const kids = (el, name) => [...(el?.children || [])].filter((c) => c.localName === name);

export function parseDash(text, base) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.documentElement;
  if (mpd.localName !== 'MPD') throw new UserError('The site did not return a video description.');
  const isProtected = doc.getElementsByTagNameNS('*', 'ContentProtection').length > 0;
  const live = mpd.getAttribute('type') === 'dynamic';
  const periods = kids(mpd, 'Period');
  const resolve = (el, from) => { const b = kids(el, 'BaseURL')[0]?.textContent.trim(); return b ? new URL(b, from).href : from; };
  const root = resolve(mpd, base);
  const total = seconds(mpd.getAttribute('mediaPresentationDuration'));
  const reps = [];
  const period = periods[0];
  if (period) {
    const pBase = resolve(period, root);
    const duration = seconds(period.getAttribute('duration')) || total;
    for (const set of kids(period, 'AdaptationSet')) {
      const sBase = resolve(set, pBase);
      for (const rep of kids(set, 'Representation')) {
        const get = (n) => rep.getAttribute(n) || set.getAttribute(n) || '';
        const type = `${get('contentType')} ${get('mimeType')}`;
        const kind = /video/.test(type) ? 'video' : /audio/.test(type) ? 'audio' : null;
        if (!kind) continue;
        reps.push({
          kind, height: Number(get('height')) || 0, bandwidth: Number(rep.getAttribute('bandwidth')) || 0,
          mime: get('mimeType'), parts: dashParts(period, set, rep, resolve(rep, sBase), duration),
        });
      }
    }
  }
  return { isProtected, live, multi: periods.length > 1, duration: total, reps };
}

/** List of { url, range? } that, written one after another, form the whole file. */
function dashParts(period, set, rep, base, duration) {
  const levels = [rep, set, period];
  const find = (n) => levels.map((l) => kids(l, n)[0]).filter(Boolean);
  const templates = find('SegmentTemplate');
  const abs = (u) => new URL(u, base).href;
  if (templates.length) {
    const get = (n) => templates.map((t) => t.getAttribute(n)).find((v) => v !== null);
    const fill = (s, v) => abs(s.replace(/\$(RepresentationID|Number|Time|Bandwidth)?(?:%0(\d+)d)?\$/g, (_, k, w) => {
      if (!k) return '$';
      const x = k === 'RepresentationID' ? rep.getAttribute('id') : k === 'Bandwidth' ? rep.getAttribute('bandwidth') : v[k];
      return String(x).padStart(Number(w) || 0, '0');
    }));
    const scale = Number(get('timescale')) || 1;
    let number = Number(get('startNumber') ?? 1);
    const parts = get('initialization') ? [{ url: fill(get('initialization'), {}) }] : [];
    const timeline = templates.map((t) => kids(t, 'SegmentTimeline')[0]).find(Boolean);
    if (timeline) {
      let time = 0;
      const end = duration * scale + Number(get('presentationTimeOffset') || 0);
      const list = kids(timeline, 'S');
      list.forEach((s, i) => {
        if (s.hasAttribute('t')) time = Number(s.getAttribute('t'));
        const d = Number(s.getAttribute('d'));
        let r = Number(s.getAttribute('r') || 0);
        if (r < 0) r = Math.ceil(((list[i + 1]?.hasAttribute('t') ? Number(list[i + 1].getAttribute('t')) : end) - time) / d) - 1;
        for (; r >= 0; r--) { parts.push({ url: fill(get('media'), { Number: number++, Time: time }) }); time += d; }
      });
    } else {
      const d = Number(get('duration'));
      const count = d ? Math.ceil((duration * scale) / d - 1e-6) : 0;
      for (let i = 0; i < count; i++) parts.push({ url: fill(get('media'), { Number: number + i, Time: i * d }) });
    }
    return parts;
  }
  const list = find('SegmentList')[0];
  if (list) {
    const init = kids(list, 'Initialization')[0];
    const part = (u, range) => ({ url: u ? abs(u) : base, range: range || undefined });
    return [
      ...(init ? [part(init.getAttribute('sourceURL'), init.getAttribute('range'))] : []),
      ...kids(list, 'SegmentURL').map((s) => part(s.getAttribute('media'), s.getAttribute('mediaRange'))),
    ];
  }
  return [{ url: base }];
}
