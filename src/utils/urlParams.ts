const PARAM_KEYS = ['url', 'manifest', 'mpd', 'm3u8', 'src'] as const;

export function readManifestUrlFromLocation(
  search = window.location.search
): { url: string; autoStart: boolean } | null {
  const params = new URLSearchParams(search);

  for (const key of PARAM_KEYS) {
    const value = params.get(key)?.trim();
    if (!value) continue;

    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;

      const autoStartParam = params.get('autostart') ?? params.get('auto');
      const autoStart =
        autoStartParam === null
          ? true
          : !['0', 'false', 'no', 'off'].includes(autoStartParam.toLowerCase());

      return { url: parsed.toString(), autoStart };
    } catch {
      // ignore invalid URLs
    }
  }

  return null;
}

export function writeManifestUrlToLocation(url: string): void {
  try {
    const next = new URL(window.location.href);
    for (const key of PARAM_KEYS) {
      next.searchParams.delete(key);
    }

    if (url.trim()) {
      next.searchParams.set('url', url.trim());
      if (!next.searchParams.has('autostart')) {
        next.searchParams.set('autostart', '1');
      }
    } else {
      next.searchParams.delete('autostart');
      next.searchParams.delete('auto');
    }

    const nextUrl = `${next.pathname}${next.search}${next.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState({}, '', nextUrl);
    }
  } catch {
    // ignore history errors
  }
}
