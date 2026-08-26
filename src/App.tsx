import { useCallback, useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { ManifestInput } from './components/ManifestInput';
import { VideoPlayer } from './components/VideoPlayer';
import { StatsPanel } from './components/StatsPanel';
import { VariantSelector } from './components/VariantSelector';
import { SegmentList } from './components/SegmentList';
import { EventLog } from './components/EventLog';
import { SettingsPanel } from './components/SettingsPanel';
import { useStreamPlayer } from './hooks/useStreamPlayer';
import { useManifestMonitor } from './hooks/useManifestMonitor';
import type { MonitorSettings, SegmentFilter, Scte35Event } from './types';
import { exportEventsAsCsv, exportEventsAsJson } from './utils/export';
import {
  loadManifestUrl,
  loadSelectedVariant,
  loadSettings,
  saveManifestUrl,
  saveSelectedVariant,
  saveSettings,
} from './utils/storage';
import {
  readManifestUrlFromLocation,
  writeManifestUrlToLocation,
} from './utils/urlParams';

function playAlertTone() {
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.value = 880;
    gain.gain.value = 0.08;

    oscillator.connect(gain);
    gain.connect(context.destination);

    oscillator.start();
    oscillator.stop(context.currentTime + 0.15);
  } catch {
    // ignore audio errors
  }
}

function App() {
  const queryManifest = readManifestUrlFromLocation();
  const [manifestUrl, setManifestUrl] = useState(
    () => queryManifest?.url || loadManifestUrl()
  );
  const [selectedVariant, setSelectedVariant] = useState(loadSelectedVariant);
  const [isMonitoring, setIsMonitoring] = useState(
    () => Boolean(queryManifest?.url && queryManifest.autoStart)
  );
  const [settings, setSettings] = useState<MonitorSettings>(loadSettings);
  const [filter, setFilter] = useState<SegmentFilter>(
    loadSettings().showOnlySignals ? 'scte35' : 'all'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const autoStarted = useRef(Boolean(queryManifest?.url && queryManifest.autoStart));

  useEffect(() => {
    if (!queryManifest?.url) return;
    saveManifestUrl(queryManifest.url);
    writeManifestUrlToLocation(queryManifest.url);
  }, [queryManifest?.url]);

  const handleNewEvents = useCallback(
    (newEvents: Scte35Event[]) => {
      if (settings.alertOnSignal && newEvents.length > 0) {
        playAlertTone();
      }
    },
    [settings.alertOnSignal]
  );

  const {
    variants,
    manifestData,
    historicalSegments,
    events,
    stats,
    error,
    lastUpdate,
    isFetching,
    streamFormat,
    fetchVariantPlaylist,
    clearHistory,
    formatVariantLabel,
  } = useManifestMonitor({
    manifestUrl,
    selectedVariant,
    isMonitoring,
    settings,
    onNewEvents: handleNewEvents,
  });

  const { videoRef, goToLive, updateCuePoints, activeFormat } = useStreamPlayer({
    manifestUrl,
    onError: setPlayerError,
  });

  useEffect(() => {
    if (variants.length === 0) return;

    const exists = variants.some((variant) => variant.url === selectedVariant);
    if (!exists) {
      // For DASH, keep monitoring/playing the MPD URL itself
      if (streamFormat === 'dash') {
        setSelectedVariant(manifestUrl);
        saveSelectedVariant(manifestUrl);
        return;
      }
      const next = variants[0].url;
      setSelectedVariant(next);
      saveSelectedVariant(next);
    }
  }, [variants, selectedVariant, streamFormat, manifestUrl]);

  useEffect(() => {
    if (manifestData?.segments) {
      updateCuePoints(manifestData.segments);
    }
  }, [manifestData, updateCuePoints]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (settings.showOnlySignals) {
      setFilter('scte35');
    }
  }, [settings.showOnlySignals]);

  useEffect(() => {
    if (autoStarted.current || !settings.autoStart || !manifestUrl.trim()) return;
    autoStarted.current = true;
    setIsMonitoring(true);
  }, [settings.autoStart, manifestUrl]);

  const handleManifestUrlChange = (url: string) => {
    setManifestUrl(url);
    saveManifestUrl(url);
    writeManifestUrlToLocation(url);
    setPlayerError(null);
  };

  const handleVariantSelect = (url: string) => {
    setSelectedVariant(url);
    saveSelectedVariant(url);
  };

  const handleSettingsChange = (next: MonitorSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const displayError = error ?? playerError;
  const formatBadge = streamFormat !== 'unknown' ? streamFormat : activeFormat;

  return (
    <div className="min-h-screen bg-slate-100">
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <Header
            isMonitoring={isMonitoring}
            isFetching={isFetching}
            streamFormat={formatBadge}
          />

          <div className="mt-6 space-y-4">
            <ManifestInput
              manifestUrl={manifestUrl}
              isMonitoring={isMonitoring}
              onManifestUrlChange={handleManifestUrlChange}
              onToggleMonitoring={() => setIsMonitoring((prev) => !prev)}
              onRefresh={fetchVariantPlaylist}
              onClearHistory={clearHistory}
            />

            {displayError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {displayError}
              </div>
            )}

            <StatsPanel stats={stats} streamFormat={formatBadge} />
          </div>
        </section>

        <SettingsPanel settings={settings} onChange={handleSettingsChange} />

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <div className="space-y-4">
            <VideoPlayer
              videoRef={videoRef}
              manifestData={manifestData}
              onGoLive={goToLive}
            />

            {streamFormat === 'hls' && (
              <VariantSelector
                variants={variants}
                selectedVariant={selectedVariant}
                formatVariantLabel={formatVariantLabel}
                onSelect={handleVariantSelect}
              />
            )}

            {streamFormat === 'dash' && variants.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="mb-2 text-sm font-semibold text-slate-800">
                  Representations DASH detectadas
                </h3>
                <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-slate-600">
                  {variants.map((variant, index) => (
                    <li key={`${variant.name}-${index}`}>
                      {formatVariantLabel(variant, index)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <EventLog events={events} />
          </div>

          <div className="min-h-[640px]">
            <SegmentList
              segments={historicalSegments}
              filter={filter}
              searchQuery={searchQuery}
              maxSegments={settings.maxSegments}
              lastUpdate={lastUpdate}
              onFilterChange={setFilter}
              onSearchChange={setSearchQuery}
              onExportJson={() => exportEventsAsJson(events)}
              onExportCsv={() => exportEventsAsCsv(events)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
