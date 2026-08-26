import { useEffect, useRef, useCallback, useState } from 'react';
import Hls from 'hls.js';
import dashjs from 'dashjs';
import { detectFormatFromUrl, type StreamFormat } from '../utils/format';

interface UseStreamPlayerOptions {
  manifestUrl: string;
  onError?: (message: string) => void;
}

export function useStreamPlayer({ manifestUrl, onError }: UseStreamPlayerOptions) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const [activeFormat, setActiveFormat] = useState<StreamFormat>('unknown');

  const destroyPlayers = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (dashRef.current) {
      dashRef.current.reset();
      dashRef.current = null;
    }
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !manifestUrl) return;

    destroyPlayers();
    const format = detectFormatFromUrl(manifestUrl);
    setActiveFormat(format);

    if (format === 'dash') {
      try {
        const player = dashjs.MediaPlayer().create();
        player.updateSettings({
          streaming: {
            delay: { liveCatchup: true },
          },
        });
        player.initialize(video, manifestUrl, true);
        dashRef.current = player;

        player.on(dashjs.MediaPlayer.events.ERROR, (event: { error?: { message?: string } }) => {
          onError?.(event?.error?.message ?? 'Erro no player DASH.');
        });
      } catch {
        onError?.('Falha ao inicializar player DASH.');
      }
    } else if (Hls.isSupported()) {
      const hls = new Hls({
        debug: false,
        enableWorker: true,
        lowLatencyMode: true,
      });

      hls.loadSource(manifestUrl);
      hls.attachMedia(video);
      hlsRef.current = hls;
      setActiveFormat('hls');

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {
          onError?.('Autoplay bloqueado. Clique em play para iniciar o vídeo.');
        });
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;

        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            onError?.('Erro de rede. Tentando recuperar...');
            hls.startLoad();
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
            onError?.('Erro de mídia. Tentando recuperar...');
            hls.recoverMediaError();
            break;
          default:
            onError?.('Erro fatal no player. Recarregue a página.');
            hls.destroy();
            break;
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = manifestUrl;
      setActiveFormat('hls');
      video.play().catch(() => {
        onError?.('Autoplay bloqueado. Clique em play para iniciar o vídeo.');
      });
    } else {
      onError?.('Formato de stream não suportado neste navegador.');
    }

    return () => {
      destroyPlayers();
    };
  }, [manifestUrl, onError, destroyPlayers]);

  const goToLive = useCallback(() => {
    const video = videoRef.current;
    const hls = hlsRef.current;
    const dash = dashRef.current;

    if (dash) {
      try {
        dash.seek(dash.duration());
      } catch {
        // ignore seek errors
      }
      video?.play();
      return;
    }

    if (hls) {
      hls.stopLoad();
      hls.nextLevel = -1;
      hls.startLoad(-1);
      video?.play();
    } else if (video) {
      video.currentTime = video.duration;
      video.play();
    }
  }, []);

  const updateCuePoints = useCallback(
    (segments: Array<{ duration: number; cue?: unknown }>) => {
      const video = videoRef.current;
      if (!video) return;

      const track = video.textTracks[0];
      if (track) {
        while (track.cues?.length) {
          track.removeCue(track.cues[0]);
        }
      }

      const scteTrack =
        track ?? video.addTextTrack('metadata', 'SCTE-35', 'pt-BR');
      scteTrack.mode = 'hidden';

      let currentTime = 0;
      for (const segment of segments) {
        if (segment.cue) {
          const cue = new VTTCue(
            currentTime,
            currentTime + Math.max(segment.duration, 0.1),
            JSON.stringify(segment.cue)
          );
          cue.line = -1;
          scteTrack.addCue(cue);
        }
        currentTime += segment.duration || 0;
      }
    },
    []
  );

  return { videoRef, goToLive, updateCuePoints, activeFormat };
}
