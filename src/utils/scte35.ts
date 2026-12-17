import type { Scte35Cue, Scte35SignalType } from '../types';

const SCTE35_CLOCK_HZ = 90000;

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64ToBytes(value: string): Uint8Array | null {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function payloadToBytes(payload: string): Uint8Array | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;

  if (/^0x/i.test(trimmed)) return hexToBytes(trimmed.slice(2));

  const asBase64 = base64ToBytes(trimmed);
  const asHex = /^[0-9a-f]+$/i.test(trimmed) ? hexToBytes(trimmed) : null;

  if (asBase64?.[0] === 0xfc) return asBase64;
  if (asHex?.[0] === 0xfc) return asHex;
  return asBase64 ?? asHex;
}

function createBitReader(bytes: Uint8Array) {
  let offset = 0;

  const read = (bits: number): number => {
    let value = 0;
    for (let i = 0; i < bits; i += 1) {
      const byteIndex = offset >> 3;
      if (byteIndex >= bytes.length) return value;
      const bitIndex = 7 - (offset & 7);
      value = value * 2 + ((bytes[byteIndex] >> bitIndex) & 1);
      offset += 1;
    }
    return value;
  };

  const skip = (bits: number) => {
    offset += bits;
  };

  return { read, skip, get offset() { return offset; } };
}

function ticksToSeconds(ticks: number): number {
  return Math.round((ticks / SCTE35_CLOCK_HZ) * 1000) / 1000;
}

function readSpliceTime(read: (bits: number) => number, skip: (bits: number) => void) {
  const timeSpecified = read(1);
  if (timeSpecified) {
    skip(6);
    return read(33);
  }
  skip(7);
  return undefined;
}

function readSegmentationDescriptor(
  read: (bits: number) => number,
  skip: (bits: number) => void,
  descriptorLength: number,
  startOffset: number,
  readerOffset: () => number
): { duration?: number; type?: Scte35SignalType } | null {
  if (descriptorLength < 9) return null;

  skip(32); // identifier
  skip(32); // segmentation_event_id
  const cancel = read(1);
  skip(7);
  if (cancel) return null;

  const programSegmentation = read(1);
  const durationFlag = read(1);
  skip(1); // delivery_not_restricted_flag
  skip(5);

  if (!programSegmentation) {
    const componentCount = read(8);
    for (let i = 0; i < componentCount; i += 1) {
      skip(8);
      if (durationFlag) skip(40);
    }
  }

  let duration: number | undefined;
  if (durationFlag && programSegmentation) {
    duration = ticksToSeconds(read(40));
  }

  const consumedBytes = Math.ceil((readerOffset() - startOffset) / 8);
  const remaining = descriptorLength - consumedBytes;
  if (remaining < 3) return { duration };

  read(8); // segmentation_upid_type
  const upidLength = read(8);
  skip(upidLength * 8);
  const segmentationTypeId = read(8);

  const outTypes = new Set([0x22, 0x30, 0x32, 0x34, 0x36, 0x38, 0x3a, 0x3c, 0x3e, 0x44, 0x46]);
  const inTypes = new Set([0x23, 0x31, 0x33, 0x35, 0x37, 0x39, 0x3b, 0x3d, 0x3f, 0x45, 0x47]);

  let type: Scte35SignalType | undefined;
  if (outTypes.has(segmentationTypeId)) type = 'SCTE35-CUE-OUT';
  else if (inTypes.has(segmentationTypeId)) type = 'SCTE35-CUE-IN';

  return { duration, type };
}

export function decodeScte35Payload(payload: string): Partial<Scte35Cue> | null {
  const bytes = payloadToBytes(payload);
  if (!bytes || bytes.length < 15 || bytes[0] !== 0xfc) return null;

  const reader = createBitReader(bytes);
  const { read, skip } = reader;

  skip(8); // table_id
  skip(1 + 1 + 2);
  skip(12); // section_length
  skip(8); // protocol_version
  const encrypted = read(1);
  skip(6);
  skip(33); // pts_adjustment
  skip(8); // cw_index
  skip(12); // tier
  const commandLength = read(12);
  const commandType = read(8);

  if (encrypted) {
    return { base64Payload: payload, type: 'SCTE35-SIGNAL' };
  }

  const cue: Partial<Scte35Cue> = {
    type: 'SCTE35-SIGNAL',
    base64Payload: payload,
  };

  if (commandType === 0x05) {
    cue.spliceEventId = String(read(32));
    const cancel = read(1);
    skip(7);
    if (!cancel) {
      const outOfNetwork = read(1) === 1;
      const programSplice = read(1) === 1;
      const durationFlag = read(1) === 1;
      const spliceImmediate = read(1) === 1;
      skip(4);

      cue.outOfNetwork = outOfNetwork;
      cue.spliceImmediate = spliceImmediate;
      cue.type = outOfNetwork ? 'SCTE35-CUE-OUT' : 'SCTE35-CUE-IN';

      if (programSplice && !spliceImmediate) {
        readSpliceTime(read, skip);
      } else if (!programSplice) {
        const componentCount = read(8);
        for (let i = 0; i < componentCount; i += 1) {
          skip(8);
          if (!spliceImmediate) readSpliceTime(read, skip);
        }
      }

      if (durationFlag) {
        skip(1); // auto_return
        skip(6);
        cue.duration = ticksToSeconds(read(33));
      }

      if (reader.offset + 32 <= bytes.length * 8) {
        cue.uniqueProgramId = read(16);
        skip(8); // avail_num
        skip(8); // avails_expected
      }
    }
  } else if (commandType === 0x06) {
    readSpliceTime(read, skip);
  } else if (commandLength > 0) {
    skip(commandLength * 8);
  }

  if (reader.offset + 16 <= bytes.length * 8) {
    const descriptorLoopLength = read(16);
    const descriptorEnd = reader.offset + descriptorLoopLength * 8;

    while (reader.offset + 16 <= descriptorEnd && reader.offset + 16 <= bytes.length * 8) {
      const tag = read(8);
      const length = read(8);
      const descriptorStart = reader.offset;

      if (tag === 0x02) {
        const segmentation = readSegmentationDescriptor(
          read,
          skip,
          length,
          descriptorStart,
          () => reader.offset
        );
        if (segmentation?.duration !== undefined && cue.duration === undefined) {
          cue.duration = segmentation.duration;
        }
        if (cue.type === 'SCTE35-SIGNAL' && segmentation?.type) {
          cue.type = segmentation.type;
          cue.outOfNetwork = segmentation.type === 'SCTE35-CUE-OUT';
        }
      }

      const consumed = reader.offset - descriptorStart;
      const remaining = length * 8 - consumed;
      if (remaining > 0) skip(remaining);
    }
  }

  return cue;
}

export function formatDurationSeconds(seconds: number): string {
  const rounded = Math.round(seconds * 1000) / 1000;
  return `${rounded}s`;
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Z0-9-]+)=("([^"]*)"|([^",]*))/gi;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(tag)) !== null) {
    attrs[match[1].toUpperCase()] = match[3] ?? match[4] ?? '';
  }

  return attrs;
}

function parseDurationValue(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function inferSignalType(tag: string): Scte35SignalType {
  const upper = tag.toUpperCase();

  if (upper.includes('SCTE35-OUT') || upper.includes('CUE-OUT')) return 'SCTE35-CUE-OUT';
  if (upper.includes('SCTE35-IN') || upper.includes('CUE-IN')) return 'SCTE35-CUE-IN';
  if (upper.startsWith('#EXT-X-DATERANGE')) return 'SCTE35-DATERANGE';
  if (upper.startsWith('#EXT-X-CUE')) return 'SCTE35-CUE';
  return 'SCTE35-SIGNAL';
}

export function parseScte35FromTag(tag: string): Scte35Cue | null {
  const trimmed = tag.trim();
  const upper = trimmed.toUpperCase();

  if (
    !upper.includes('SCTE35') &&
    !upper.startsWith('#EXT-X-CUE-OUT') &&
    !upper.startsWith('#EXT-X-CUE-IN') &&
    !upper.startsWith('#EXT-X-CUE:')
  ) {
    return null;
  }

  const attrs = parseAttributes(trimmed);
  const type = inferSignalType(trimmed);

  const cue: Scte35Cue = {
    type,
    rawTag: trimmed,
  };

  if (attrs['PLANNED-DURATION']) {
    cue.plannedDuration = parseDurationValue(attrs['PLANNED-DURATION']);
  }

  if (attrs.DURATION) {
    cue.duration = parseDurationValue(attrs.DURATION);
  }

  if (attrs.ID) cue.dateRangeId = attrs.ID;
  if (attrs['START-DATE']) cue.startDate = attrs['START-DATE'];
  if (attrs['END-DATE']) cue.endDate = attrs['END-DATE'];

  const outOfNetwork = attrs.OUT ?? attrs['SCTE35-OUT'];
  if (outOfNetwork !== undefined) {
    cue.outOfNetwork = outOfNetwork === '1' || outOfNetwork.toLowerCase() === 'true';
  }

  if (attrs['SPLICE-IMMEDIATE']) {
    cue.spliceImmediate =
      attrs['SPLICE-IMMEDIATE'] === '1' ||
      attrs['SPLICE-IMMEDIATE'].toLowerCase() === 'true';
  }

  if (attrs['SPLICE-EVENT-ID']) cue.spliceEventId = attrs['SPLICE-EVENT-ID'];
  if (attrs['UNIQUE-PROGRAM-ID']) {
    const id = parseInt(attrs['UNIQUE-PROGRAM-ID'], 10);
    if (Number.isFinite(id)) cue.uniqueProgramId = id;
  }

  const programMatch =
    trimmed.match(/SCTE35-CMD=0x([0-9A-F]+)/i) ??
    trimmed.match(/PROGRAM-ID=([0-9]+)/i);
  if (programMatch) cue.programId = programMatch[1];

  const payloadMatch =
    trimmed.match(/SCTE35-OUT=0x([0-9A-F]+)/i) ??
    trimmed.match(/SCTE35-IN=0x([0-9A-F]+)/i);
  if (payloadMatch) cue.base64Payload = `0x${payloadMatch[1]}`;

  if (upper.startsWith('#EXT-X-CUE-OUT')) {
    cue.type = 'SCTE35-CUE-OUT';
    const durationMatch =
      trimmed.match(/#EXT-X-CUE-OUT:([\d.]+)/i) ??
      trimmed.match(/DURATION=([\d.]+)/i);
    if (durationMatch) cue.duration = parseFloat(durationMatch[1]);
    cue.outOfNetwork = true;
  }

  if (upper.startsWith('#EXT-X-CUE-IN')) {
    cue.type = 'SCTE35-CUE-IN';
    cue.outOfNetwork = false;
  }

  if (upper.startsWith('#EXT-OATCLS-SCTE35:') || upper.startsWith('#EXT-X-SCTE35:')) {
    cue.type = 'SCTE35-SIGNAL';
    const payload = trimmed.split(':').slice(1).join(':').trim();
    if (payload) cue.base64Payload = payload;
  }

  if (!cue.duration && cue.plannedDuration) {
    cue.duration = cue.plannedDuration;
  }

  if (cue.base64Payload) {
    const decoded = decodeScte35Payload(cue.base64Payload);
    if (decoded) {
      if (decoded.duration !== undefined) cue.duration = decoded.duration;
      if (decoded.spliceEventId && !cue.spliceEventId) {
        cue.spliceEventId = decoded.spliceEventId;
      }
      if (decoded.uniqueProgramId !== undefined && cue.uniqueProgramId === undefined) {
        cue.uniqueProgramId = decoded.uniqueProgramId;
      }
      if (decoded.outOfNetwork !== undefined && cue.outOfNetwork === undefined) {
        cue.outOfNetwork = decoded.outOfNetwork;
      }
      if (decoded.spliceImmediate !== undefined) {
        cue.spliceImmediate = decoded.spliceImmediate;
      }
      if (cue.type === 'SCTE35-SIGNAL' && decoded.type && decoded.type !== 'SCTE35-SIGNAL') {
        cue.type = decoded.type;
      }
    }
  }

  return cue;
}

export function hasScte35(segment: { cue?: Scte35Cue }): boolean {
  return segment.cue !== undefined;
}

export function isCueOut(cue: Pick<Scte35Cue, 'type' | 'outOfNetwork'>): boolean {
  return cue.type.includes('OUT') || cue.outOfNetwork === true;
}

export function isCueIn(cue: Pick<Scte35Cue, 'type' | 'outOfNetwork'>): boolean {
  return cue.type.includes('IN') || cue.outOfNetwork === false;
}

export function formatOutMarker(cue: Scte35Cue): string | null {
  if (isCueOut(cue)) {
    return cue.duration !== undefined ? `out=${formatDurationSeconds(cue.duration)}` : 'out=';
  }
  if (isCueIn(cue)) return 'in';
  return null;
}

export function getSignalLabel(type: Scte35SignalType): string {
  const labels: Record<Scte35SignalType, string> = {
    'SCTE35-OUT': 'Ad Break Out',
    'SCTE35-IN': 'Return to Program',
    'SCTE35-CUE-OUT': 'Cue Out (Ad Start)',
    'SCTE35-CUE-IN': 'Cue In (Ad End)',
    'SCTE35-SIGNAL': 'SCTE-35 Signal',
    'SCTE35-DATERANGE': 'DateRange Marker',
    'SCTE35-CUE': 'Cue Marker',
  };
  return labels[type] ?? type;
}

export function getSignalColor(type: Scte35SignalType): string {
  if (type.includes('OUT')) return 'amber';
  if (type.includes('IN')) return 'emerald';
  if (type === 'SCTE35-DATERANGE') return 'violet';
  return 'yellow';
}
