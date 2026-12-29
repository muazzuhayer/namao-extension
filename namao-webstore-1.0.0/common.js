// Classification and naming rules shared by the background worker, popup and offscreen page.
export const EXT = {
  video: ['mp4', 'webm', 'mkv', 'mov', 'm4v', 'avi', 'flv', 'wmv', '3gp', 'ogv', 'mpg', 'mpeg'],
  audio: ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'wma'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp', 'tif', 'tiff'],
  file: ['pdf', 'zip', 'rar', '7z', 'tar', 'gz', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'csv', 'txt', 'rtf', 'epub', 'mobi', 'apk', 'exe', 'msi', 'dmg', 'iso', 'srt', 'vtt', 'odt', 'ods'],
};
const MIME_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
  'video/x-flv': 'flv', 'video/3gpp': '3gp', 'video/ogg': 'ogv', 'video/x-msvideo': 'avi',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
  'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/webm': 'webm',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/vnd.rar': 'rar', 'application/x-rar-compressed': 'rar', 'application/x-7z-compressed': '7z',
  'application/epub+zip': 'epub', 'application/vnd.android.package-archive': 'apk',
};
const HLS_MIME = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'];

export const extOf = (url) => {
  try {
    const last = new URL(url).pathname.split('/').pop();
    return (last.match(/\.([a-z0-9]{2,5})$/i)?.[1] || '').toLowerCase();
  } catch { return ''; }
};

/** Returns { kind, stream?, ext } or null when the resource is not something to offer. */
export function classify(url, mime = '') {
  const ext = extOf(url);
  mime = mime.split(';')[0].trim().toLowerCase();
  if (ext === 'm3u8' || HLS_MIME.includes(mime)) return { kind: 'video', stream: 'hls', ext: 'mp4' };
  if (ext === 'mpd' || mime === 'application/dash+xml') return { kind: 'video', stream: 'dash', ext: 'mp4' };
  // Pieces of a stream: the playlist is what gets offered, not these.
  if (['ts', 'm4s', 'cmfv', 'cmfa', 'key'].includes(ext) || mime === 'video/mp2t' || mime === 'video/iso.segment') return null;
  const byMime = MIME_EXT[mime];
  if (byMime) return { kind: kindOfExt(byMime, mime), ext: byMime };
  if (/^(video|audio|image)\//.test(mime)) return { kind: mime.split('/')[0], ext };
  // A web page or script that merely has a file-like address is not that file.
  if (/^(text\/html|text\/css|application\/json|(text|application)\/(x-)?javascript)/.test(mime)) return null;
  const kind = kindOfExt(ext);
  return kind ? { kind, ext } : null;
}
function kindOfExt(ext, mime = '') {
  if (mime.startsWith('audio/')) return 'audio';
  return Object.keys(EXT).find((k) => EXT[k].includes(ext)) || null;
}

const hostIs = (host, d) => host === d || host.endsWith('.' + d);
const UNSUPPORTED = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'googlevideo.com'];
export function isUnsupported(url) {
  try { const h = new URL(url).hostname; return UNSUPPORTED.some((d) => hostIs(h, d)); } catch { return false; }
}
export const isWeb = (url) => /^https?:\/\//i.test(url || '');

export function cleanName(s, max = 120) {
  s = (s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|~%]/g, ' ').replace(/\s+/g, ' ').trim();
  s = [...s].slice(0, max).join('').replace(/^[.\s]+|[.\s]+$/g, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? '_' + s : s;
}
export function urlBase(url) {
  try {
    let last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    try { last = decodeURIComponent(last); } catch { /* keep as is */ }
    return cleanName(last.replace(/\.[a-z0-9]{2,5}$/i, ''));
  } catch { return ''; }
}
export function displayName(item) {
  const own = urlBase(item.url);
  // Media addresses are mostly random ids, so the page title reads better.
  if (item.kind === 'video' || item.kind === 'audio') return cleanName(item.title) || own || 'video';
  return own || cleanName(item.title) || 'file';
}
export function fileName(item, ext = item.ext) {
  return displayName(item) + (ext ? '.' + ext : '');
}
export function formatSize(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}
