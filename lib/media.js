// Validation for watch-party media links. Only direct video files and YouTube
// links are accepted so the watch stage never embeds arbitrary third-party pages.

const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com']);
const VIDEO_EXT = /\.(mp4|webm|ogg|ogv|m4v|mov)$/i;
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

export function parseMediaUrl(raw) {
  const input = String(raw ?? '').trim();
  if (!input || input.length > 500) return null;
  if (/[<>\"'`\s\\\\]/.test(input)) return null;

  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.replace(/^www\./i, '').toLowerCase();

  if (YOUTUBE_HOSTS.has(host)) {
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = url.pathname.slice(1).split('/')[0] ?? '';
    } else if (url.searchParams.get('v')) {
      videoId = url.searchParams.get('v');
    } else {
      const match = url.pathname.match(/\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{6,20})/);
      videoId = match?.[1] ?? '';
    }
    if (!VIDEO_ID.test(videoId)) return null;
    return {
      kind: 'youtube',
      url: `https://www.youtube.com/embed/${videoId}?enablejsapi=1&rel=0&modestbranding=1&playsinline=1`,
      title: 'YouTube video',
    };
  }

  if (!VIDEO_EXT.test(url.pathname)) return null;
  const fileName = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? 'Video');
  return { kind: 'file', url: url.toString(), title: fileName.slice(0, 80) || 'Video' };
}
