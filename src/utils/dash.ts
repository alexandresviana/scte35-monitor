import type { ManifestData, Segment, Scte35Cue, VariantInfo } from '../types';

const SCTE35_SCHEMES = [
  'urn:scte:scte35:2013:xml',
  'urn:scte:scte35:2014:xml+bin',
  'urn:scte:scte35:2013:bin',
  'urn:scte:scte35:2014:bin',
  'urn:scte:scte35:2015:xml',
];

function attr(el: Element, name: string): string | undefined {
  return el.getAttribute(name) ?? undefined;
}

function parseNumber(value?: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseDurationSeconds(value?: string): number | undefined {
  if (!value) return undefined;

  // ISO 8601 duration: PT1H2M3.5S
  const iso = value.match(
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i
  );
  if (iso) {
    const hours = Number(iso[4] ?? 0);
    const minutes = Number(iso[5] ?? 0);
    const seconds = Number(iso[6] ?? 0);
    return hours * 3600 + minutes * 60 + seconds;
  }

  const asNumber = Number(value);
  return Number.isFinite(asNumber) ? asNumber : undefined;
}

function ticksToSeconds(ticks: number, timescale: number): number {
  if (!timescale) return ticks;
  return ticks / timescale;
}

function isScte35Scheme(schemeIdUri?: string): boolean {
  if (!schemeIdUri) return false;
  const lower = schemeIdUri.toLowerCase();
  return (
    SCTE35_SCHEMES.some((s) => lower === s) ||
    lower.includes('scte35') ||
    lower.includes('scte:35')
  );
}

function textContent(el: Element): string {
  return (el.textContent ?? '').trim();
}

function elementsByLocalName(root: ParentNode, localName: string): Element[] {
  const lower = localName.toLowerCase();
  return Array.from(
    (root as Document | Element).getElementsByTagNameNS?.('*', localName) ??
      (root as Document | Element).getElementsByTagName(localName)
  ).filter((el) => el.localName.toLowerCase() === lower);
}

function decodeScte35Binary(base64: string): Partial<Scte35Cue> | null {
  try {
    const normalized = base64.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    if (bytes.length < 20 || bytes[0] !== 0xfc) return null;

    const spliceCommandType = bytes[13];
    if (spliceCommandType !== 0x05) {
      return {
        type: 'SCTE35-SIGNAL',
        base64Payload: base64,
      };
    }

    const spliceEventId =
      ((bytes[14] << 24) | (bytes[15] << 16) | (bytes[16] << 8) | bytes[17]) >>> 0;
    const flags = bytes[19];
    const outOfNetwork = (flags & 0x80) !== 0;

    return {
      type: outOfNetwork ? 'SCTE35-CUE-OUT' : 'SCTE35-CUE-IN',
      outOfNetwork,
      spliceEventId: String(spliceEventId),
      base64Payload: base64,
    };
  } catch {
    return {
      type: 'SCTE35-SIGNAL',
      base64Payload: base64,
    };
  }
}

function inferCueFromEventPayload(payload: string, eventXml: string): Scte35Cue {
  const binaryCue =
    /^[A-Za-z0-9+/_=-]+$/.test(payload.trim()) && payload.trim().length > 16
      ? decodeScte35Binary(payload.trim())
      : null;

  if (binaryCue?.type) {
    return {
      type: binaryCue.type,
      outOfNetwork: binaryCue.outOfNetwork,
      spliceEventId: binaryCue.spliceEventId,
      duration: binaryCue.duration,
      base64Payload: binaryCue.base64Payload ?? payload.trim(),
      rawTag: eventXml.slice(0, 500),
    };
  }

  const upper = payload.toUpperCase();
  let type: Scte35Cue['type'] = 'SCTE35-SIGNAL';

  if (
    upper.includes('SPLICE_INSERT') &&
    (upper.includes('OUTOFNETWORKINDICATOR="TRUE"') ||
      upper.includes('OUT_OF_NETWORK_INDICATOR="1"') ||
      upper.includes('<OUTOFNETWORKINDICATOR>TRUE'))
  ) {
    type = 'SCTE35-CUE-OUT';
  } else if (
    upper.includes('SPLICE_INSERT') &&
    (upper.includes('OUTOFNETWORKINDICATOR="FALSE"') ||
      upper.includes('OUT_OF_NETWORK_INDICATOR="0"') ||
      upper.includes('<OUTOFNETWORKINDICATOR>FALSE'))
  ) {
    type = 'SCTE35-CUE-IN';
  } else if (upper.includes('CUE-OUT') || upper.includes('SPLICEOUT')) {
    type = 'SCTE35-CUE-OUT';
  } else if (upper.includes('CUE-IN') || upper.includes('SPLICEIN')) {
    type = 'SCTE35-CUE-IN';
  }

  const cue: Scte35Cue = {
    type,
    rawTag: eventXml.slice(0, 500),
  };

  const durationMatch =
    payload.match(/duration(?:Ticks)?=["']?(\d+(?:\.\d+)?)/i) ??
    payload.match(/<Duration>(\d+(?:\.\d+)?)<\/Duration>/i);
  if (durationMatch) {
    const duration = Number(durationMatch[1]);
    if (Number.isFinite(duration)) cue.duration = duration;
  }

  const eventIdMatch =
    payload.match(/spliceEventID=["']?(\d+)/i) ??
    payload.match(/<SpliceEventID>(\d+)<\/SpliceEventID>/i);
  if (eventIdMatch) cue.spliceEventId = eventIdMatch[1];

  const uniqueProgramMatch =
    payload.match(/uniqueProgramId=["']?(\d+)/i) ??
    payload.match(/<UniqueProgramId>(\d+)<\/UniqueProgramId>/i);
  if (uniqueProgramMatch) {
    cue.uniqueProgramId = Number(uniqueProgramMatch[1]);
  }

  if (/^[A-Za-z0-9+/=]+$/.test(payload) && payload.length > 16) {
    cue.base64Payload = payload;
  } else if (payload.length > 0 && !payload.includes('<')) {
    cue.base64Payload = payload.slice(0, 200);
  }

  if (type === 'SCTE35-CUE-OUT') cue.outOfNetwork = true;
  if (type === 'SCTE35-CUE-IN') cue.outOfNetwork = false;

  return cue;
}

function parseEventStreams(
  root: Element,
  defaultTimescale: number
): Segment[] {
  const segments: Segment[] = [];
  const eventStreams = elementsByLocalName(root, 'EventStream');

  for (const stream of eventStreams) {
    const scheme = attr(stream, 'schemeIdUri');
    if (!isScte35Scheme(scheme)) continue;

    const timescale = parseNumber(attr(stream, 'timescale')) ?? defaultTimescale;
    const events = elementsByLocalName(stream, 'Event');

    for (const event of events) {
      const presentationTicks = parseNumber(attr(event, 'presentationTime')) ?? 0;
      const durationTicks = parseNumber(attr(event, 'duration'));
      const eventId = attr(event, 'id');
      const presentationTime = ticksToSeconds(presentationTicks, timescale);
      const duration = durationTicks
        ? ticksToSeconds(durationTicks, timescale)
        : undefined;

      const binary =
        elementsByLocalName(event, 'Signal')
          .flatMap((signal) => elementsByLocalName(signal, 'Binary'))
          .map(textContent)
          .find(Boolean) ??
        elementsByLocalName(event, 'Binary').map(textContent).find(Boolean);

      const payload = binary || textContent(event) || event.outerHTML;
      const cue = inferCueFromEventPayload(payload, event.outerHTML);

      if (duration !== undefined) cue.duration = duration;
      if (eventId) cue.spliceEventId = cue.spliceEventId ?? eventId;
      cue.dateRangeId = eventId;
      cue.programId = scheme;

      segments.push({
        uri: `dash-event://${eventId ?? presentationTicks}@${presentationTime.toFixed(3)}s`,
        duration: duration ?? 0,
        title: `EventStream ${scheme}`,
        dateTimeString: `${presentationTime.toFixed(3)}s`,
        mediaSequence: Math.round(presentationTicks),
        cue,
      });
    }
  }

  return segments;
}

function parseVideoRepresentations(
  mpd: Element,
  manifestUrl: string
): VariantInfo[] {
  const variants: VariantInfo[] = [];
  const adaptationSets = Array.from(mpd.getElementsByTagName('AdaptationSet'));

  for (const adaptation of adaptationSets) {
    const contentType = (attr(adaptation, 'contentType') ?? '').toLowerCase();
    const mimeType = (attr(adaptation, 'mimeType') ?? '').toLowerCase();
    const isVideo =
      contentType.includes('video') ||
      mimeType.includes('video') ||
      (!contentType && !mimeType);

    if (!isVideo && (contentType.includes('audio') || mimeType.includes('audio'))) {
      continue;
    }

    const representations = Array.from(adaptation.getElementsByTagName('Representation'));
    for (const representation of representations) {
      const id = attr(representation, 'id') ?? `rep-${variants.length + 1}`;
      const bandwidth = parseNumber(attr(representation, 'bandwidth'));
      const width = parseNumber(attr(representation, 'width'));
      const height = parseNumber(attr(representation, 'height'));
      const codecs =
        attr(representation, 'codecs') ?? attr(adaptation, 'codecs');
      const frameRate =
        parseNumber(attr(representation, 'frameRate')) ??
        parseNumber(attr(adaptation, 'frameRate'));

      const baseUrlEl =
        representation.getElementsByTagName('BaseURL')[0] ??
        adaptation.getElementsByTagName('BaseURL')[0] ??
        mpd.getElementsByTagName('BaseURL')[0];

      const baseUrl = baseUrlEl ? textContent(baseUrlEl) : '';
      const absolute = baseUrl
        ? new URL(baseUrl, manifestUrl).toString()
        : manifestUrl;

      variants.push({
        url: absolute,
        bandwidth,
        resolution: width && height ? `${width}x${height}` : undefined,
        codecs,
        frameRate,
        name: `Representation ${id}`,
      });
    }
  }

  if (variants.length === 0) {
    return [{ url: manifestUrl, name: 'DASH MPD' }];
  }

  return variants.sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
}

function expandDashTemplate(
  template: string,
  values: { number?: number; time?: number; representationId?: string }
): string {
  return template
    .replace(/\$RepresentationID\$/g, values.representationId ?? '0')
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_match, width) => {
      const number = String(values.number ?? 0);
      return width ? number.padStart(Number(width), '0') : number;
    })
    .replace(/\$Time\$/g, String(values.time ?? 0));
}

function parseSegmentTimeline(
  mpd: Element,
  manifestUrl: string
): Segment[] {
  const segments: Segment[] = [];
  const templates = elementsByLocalName(mpd, 'SegmentTemplate');

  for (const template of templates) {
    const representation = template.closest('Representation');
    const adaptation = template.closest('AdaptationSet');
    const contentType = (
      attr(adaptation ?? template, 'contentType') ??
      attr(representation ?? template, 'mimeType') ??
      ''
    ).toLowerCase();

    if (contentType.includes('audio')) continue;

    const representationId = attr(representation ?? template, 'id') ?? '0';
    const timescale = parseNumber(attr(template, 'timescale')) ?? 1;
    const media = attr(template, 'media') ?? 'segment-$Number$.m4s';
    const startNumber = parseNumber(attr(template, 'startNumber')) ?? 1;
    const fixedDuration = parseNumber(attr(template, 'duration'));
    const timeline = elementsByLocalName(template, 'SegmentTimeline')[0];

    if (timeline) {
      let number = startNumber;
      let time = 0;
      const sElements = elementsByLocalName(timeline, 'S');

      for (const s of sElements) {
        const t = parseNumber(attr(s, 't'));
        const d = parseNumber(attr(s, 'd')) ?? fixedDuration ?? 0;
        const r = parseNumber(attr(s, 'r')) ?? 0;
        if (t !== undefined) time = t;

        for (let i = 0; i <= r; i += 1) {
          const durationSec = ticksToSeconds(d, timescale);
          const uri = expandDashTemplate(media, {
            number,
            time,
            representationId,
          });

          segments.push({
            uri: new URL(uri, manifestUrl).toString(),
            duration: durationSec,
            mediaSequence: number,
            dateTimeString: `${ticksToSeconds(time, timescale).toFixed(3)}s`,
          });

          time += d;
          number += 1;
        }
      }
    } else if (fixedDuration) {
      const durationSec = ticksToSeconds(fixedDuration, timescale);
      for (let i = 0; i < 12; i += 1) {
        const number = startNumber + i;
        const uri = expandDashTemplate(media, { number, representationId });
        segments.push({
          uri: new URL(uri, manifestUrl).toString(),
          duration: durationSec,
          mediaSequence: number,
        });
      }
    }
  }

  const segmentLists = elementsByLocalName(mpd, 'SegmentList');
  for (const list of segmentLists) {
    const timescale = parseNumber(attr(list, 'timescale')) ?? 1;
    const duration = parseNumber(attr(list, 'duration'));
    const urls = elementsByLocalName(list, 'SegmentURL');

    urls.forEach((segmentUrl, index) => {
      const media = attr(segmentUrl, 'media');
      if (!media) return;
      segments.push({
        uri: new URL(media, manifestUrl).toString(),
        duration: duration ? ticksToSeconds(duration, timescale) : 0,
        mediaSequence: index + 1,
      });
    });
  }

  return segments;
}

function mergeEventCuesOntoSegments(
  mediaSegments: Segment[],
  eventSegments: Segment[]
): Segment[] {
  if (eventSegments.length === 0) return mediaSegments;
  if (mediaSegments.length === 0) return eventSegments;

  const result = mediaSegments.map((segment) => ({ ...segment }));

  for (const event of eventSegments) {
    const eventTime = Number(event.dateTimeString?.replace('s', '')) || 0;
    let cursor = 0;
    let attached = false;

    for (const segment of result) {
      const next = cursor + (segment.duration || 0);
      if (eventTime >= cursor && eventTime < next) {
        if (!segment.cue) segment.cue = event.cue;
        attached = true;
        break;
      }
      cursor = next;
    }

    if (!attached) {
      result.push(event);
    }
  }

  return result;
}

export function parseDashMpd(content: string, manifestUrl: string): {
  variants: VariantInfo[];
  manifest: ManifestData;
} {
  const doc = new DOMParser().parseFromString(content, 'application/xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('MPD inválido: falha ao parsear XML');
  }

  const mpd = doc.getElementsByTagName('MPD')[0];
  if (!mpd) {
    throw new Error('MPD inválido: elemento <MPD> não encontrado');
  }

  const type = (attr(mpd, 'type') ?? 'static').toLowerCase();
  const mediaPresentationDuration = parseDurationSeconds(
    attr(mpd, 'mediaPresentationDuration')
  );
  const minBufferTime = parseDurationSeconds(attr(mpd, 'minBufferTime')) ?? 0;
  const defaultTimescale = 1;

  const variants = parseVideoRepresentations(mpd, manifestUrl);
  const eventSegments = parseEventStreams(mpd, defaultTimescale);
  const mediaSegments = parseSegmentTimeline(mpd, manifestUrl);
  const segments = mergeEventCuesOntoSegments(mediaSegments, eventSegments);

  const targetDuration =
    segments.reduce((max, s) => Math.max(max, s.duration || 0), 0) ||
    minBufferTime ||
    0;

  return {
    variants,
    manifest: {
      segments,
      targetDuration,
      mediaSequence: segments[0]?.mediaSequence ?? 0,
      discontinuitySequence: 0,
      endList: type !== 'dynamic',
      playlistType: type === 'dynamic' ? 'LIVE' : 'VOD',
      format: 'dash',
      mediaPresentationDuration,
    },
  };
}
