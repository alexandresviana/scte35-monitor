export type StreamFormat = 'hls' | 'dash' | 'unknown';

export function detectFormatFromUrl(url: string): StreamFormat {
  const lower = url.toLowerCase().split('?')[0];
  if (lower.endsWith('.mpd')) return 'dash';
  if (lower.endsWith('.m3u8') || lower.endsWith('.m3u')) return 'hls';
  return 'unknown';
}

export function detectFormatFromContent(content: string): StreamFormat {
  const trimmed = content.trim();

  if (trimmed.startsWith('#EXTM3U')) return 'hls';

  if (
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('<MPD') ||
    trimmed.startsWith('<mpd') ||
    /<MPD[\s>]/i.test(trimmed)
  ) {
    return 'dash';
  }

  return 'unknown';
}

export function detectStreamFormat(url: string, content?: string): StreamFormat {
  if (content) {
    const fromContent = detectFormatFromContent(content);
    if (fromContent !== 'unknown') return fromContent;
  }
  return detectFormatFromUrl(url);
}
