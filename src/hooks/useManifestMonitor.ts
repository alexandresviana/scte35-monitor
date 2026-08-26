import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import type {
  ManifestData,
  MonitorSettings,
  MonitorStats,
  Segment,
  Scte35Event,
  VariantInfo,
} from '../types';
import {
  fetchManifestText,
  formatVariantLabel,
  parseAnyManifest,
} from '../utils/manifest';
import type { StreamFormat } from '../utils/format';
import { hasScte35 } from '../utils/scte35';

function createEventId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function computeStats(
  segments: Segment[],
  pollIntervalMs: number,
  isLive: boolean
): MonitorStats {
  const scteSegments = segments.filter(hasScte35);
  const lastSignal = scteSegments.at(-1);

  return {
    totalSegments: segments.length,
    scte35Count: scteSegments.length,
    cueOutCount: scteSegments.filter((s) => s.cue?.type.includes('OUT')).length,
    cueInCount: scteSegments.filter((s) => s.cue?.type.includes('IN')).length,
    signalCount: scteSegments.filter((s) => s.cue?.type === 'SCTE35-SIGNAL').length,
    lastSignalAt: lastSignal?.timestamp ?? null,
    pollingIntervalMs: pollIntervalMs,
    isLive,
  };
}

interface UseManifestMonitorOptions {
  manifestUrl: string;
  selectedVariant: string;
  isMonitoring: boolean;
  settings: MonitorSettings;
  onNewEvents?: (events: Scte35Event[]) => void;
}

export function useManifestMonitor({
  manifestUrl,
  selectedVariant,
  isMonitoring,
  settings,
  onNewEvents,
}: UseManifestMonitorOptions) {
  const [variants, setVariants] = useState<VariantInfo[]>([]);
  const [manifestData, setManifestData] = useState<ManifestData | null>(null);
  const [historicalSegments, setHistoricalSegments] = useState<Segment[]>([]);
  const [events, setEvents] = useState<Scte35Event[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [isFetching, setIsFetching] = useState(false);
  const [streamFormat, setStreamFormat] = useState<StreamFormat>('unknown');
  const seenEventKeys = useRef<Set<string>>(new Set());

  const updateHistoricalSegments = useCallback(
    (newSegments: Segment[]) => {
      const timestamped = newSegments.map((segment) => ({
        ...segment,
        timestamp: new Date(),
      }));

      const freshSegments = timestamped.filter((segment) => {
        const key = [
          segment.uri,
          segment.cue?.type,
          segment.cue?.rawTag,
          segment.mediaSequence,
          segment.cue?.spliceEventId,
        ].join('|');

        if (seenEventKeys.current.has(`seg:${key}`)) return false;
        seenEventKeys.current.add(`seg:${key}`);
        return true;
      });

      if (freshSegments.length === 0) return;

      setHistoricalSegments((prev) => {
        const combined = [...prev, ...freshSegments];
        return combined.slice(-settings.maxSegments);
      });

      const newEvents: Scte35Event[] = [];
      for (const segment of freshSegments) {
        if (!segment.cue) continue;

        const key = [
          segment.uri,
          segment.cue.type,
          segment.cue.rawTag,
          segment.mediaSequence,
          segment.cue.spliceEventId,
        ].join('|');

        if (seenEventKeys.current.has(`evt:${key}`)) continue;
        seenEventKeys.current.add(`evt:${key}`);

        newEvents.push({
          id: createEventId(),
          detectedAt: segment.timestamp!,
          segmentUri: segment.uri,
          segmentDuration: segment.duration,
          mediaSequence: segment.mediaSequence,
          cue: segment.cue,
        });
      }

      if (newEvents.length > 0) {
        setEvents((prev) => [...prev, ...newEvents].slice(-settings.maxSegments));
        onNewEvents?.(newEvents);
      }
    },
    [settings.maxSegments, onNewEvents]
  );

  const fetchAndParse = useCallback(async () => {
    if (!manifestUrl) return;

    setIsFetching(true);
    try {
      const { content, format } = await fetchManifestText(
        manifestUrl,
        settings.useCorsProxy
      );
      const parsed = parseAnyManifest(content, manifestUrl);

      setStreamFormat(format);
      setVariants(parsed.variants);
      setManifestData(parsed.manifest);
      updateHistoricalSegments(parsed.manifest.segments);
      setLastUpdate(new Date());
      setError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha ao buscar/analisar manifest.';
      setError(message);
    } finally {
      setIsFetching(false);
    }
  }, [manifestUrl, settings.useCorsProxy, updateHistoricalSegments]);

  useEffect(() => {
    if (!manifestUrl || !isMonitoring) return;

    fetchAndParse();
    const interval = setInterval(fetchAndParse, settings.pollIntervalMs);
    return () => clearInterval(interval);
  }, [manifestUrl, isMonitoring, settings.pollIntervalMs, fetchAndParse]);

  // Keep selectedVariant in sync for HLS media playlists / DASH representations
  useEffect(() => {
    if (!isMonitoring || !selectedVariant || streamFormat !== 'hls') return;
    if (selectedVariant === manifestUrl) return;

    // For HLS multi-variant, also poll the selected media playlist for SCTE tags
    let cancelled = false;

    const pollVariant = async () => {
      try {
        const { content, format } = await fetchManifestText(
          selectedVariant,
          settings.useCorsProxy
        );
        if (cancelled || format !== 'hls') return;

        const parsed = parseAnyManifest(content, selectedVariant);
        setManifestData(parsed.manifest);
        updateHistoricalSegments(parsed.manifest.segments);
        setLastUpdate(new Date());
        setError(null);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error ? err.message : 'Falha ao buscar variant playlist.';
        setError(message);
      }
    };

    pollVariant();
    const interval = setInterval(pollVariant, settings.pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [
    isMonitoring,
    selectedVariant,
    manifestUrl,
    streamFormat,
    settings.pollIntervalMs,
    settings.useCorsProxy,
    updateHistoricalSegments,
  ]);

  const stats = useMemo(
    () =>
      computeStats(
        historicalSegments,
        settings.pollIntervalMs,
        manifestData ? !manifestData.endList : true
      ),
    [historicalSegments, settings.pollIntervalMs, manifestData]
  );

  const clearHistory = useCallback(() => {
    setHistoricalSegments([]);
    setEvents([]);
    seenEventKeys.current.clear();
  }, []);

  return {
    variants,
    manifestData,
    historicalSegments,
    events,
    stats,
    error,
    lastUpdate,
    isFetching,
    streamFormat,
    fetchMasterPlaylist: fetchAndParse,
    fetchVariantPlaylist: fetchAndParse,
    clearHistory,
    formatVariantLabel,
  };
}
