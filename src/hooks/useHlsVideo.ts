import { RefObject, useEffect, useRef } from "react";
import Hls from "hls.js";
import { TauriHlsLoader } from "../utils/hlsLoader";

interface UseHlsVideoOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  url: string | null;
  isHls: boolean;
  isLive?: boolean;
  isDvrLive?: boolean;
  playbackRate?: number;
  onError?: (msg: string) => void;
}

/**
 * Shared hook to attach either an HLS (.m3u8 via Rust proxy TauriHlsLoader)
 * or direct MP4/local media URL to a <video> element without duplicating setup logic.
 */
export function useHlsVideo({
  videoRef,
  url,
  isHls,
  isLive = false,
  isDvrLive = false,
  playbackRate = 1,
  onError,
}: UseHlsVideoOptions) {
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !url) return;

    let hls: Hls | null = null;
    let networkRetries = 0;
    let mediaRecovered = false;
    let jumpedToLiveEdge = false;
    const t0 = performance.now();
    let loggedLevel = false;
    let loggedFragLoad = false;
    let loggedFragLoaded = false;
    let loggedLoadedData = false;
    let loggedPlaying = false;

    const onLoadedDataTiming = () => {
      if (loggedLoadedData) return;
      loggedLoadedData = true;
      console.info(`[player-timing] loadeddata=${(performance.now() - t0).toFixed(1)}ms isHls=${isHls}`);
    };
    const onPlayingTiming = () => {
      if (loggedPlaying) return;
      loggedPlaying = true;
      console.info(`[player-timing] playing=${(performance.now() - t0).toFixed(1)}ms isHls=${isHls}`);
    };
    videoEl.addEventListener("loadeddata", onLoadedDataTiming);
    videoEl.addEventListener("playing", onPlayingTiming);

    if (isHls) {
      if (Hls.isSupported()) {
        hls = new Hls({
          loader: TauriHlsLoader as any,
          enableWorker: true,
          startFragPrefetch: true,
          capLevelToPlayerSize: true,
          abrEwmaDefaultEstimate: 5_000_000,
          lowLatencyMode: isLive && !isDvrLive,
          backBufferLength: isLive ? 1800 : 90,
          maxBufferLength: isDvrLive ? 60 : 30,
          startPosition: isDvrLive ? -1 : -1,
        });
        hls.loadSource(url);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          console.info(`[player-timing] master_manifest_parsed=${(performance.now() - t0).toFixed(1)}ms`);
          videoEl.playbackRate = playbackRate;
          videoEl.play().catch(() => {});
        });
        hls.on(Hls.Events.LEVEL_LOADED, () => {
          if (!loggedLevel) {
            loggedLevel = true;
            console.info(`[player-timing] quality_playlist_loaded=${(performance.now() - t0).toFixed(1)}ms`);
          }
        });
        hls.on(Hls.Events.FRAG_LOADING, (_ev, data) => {
          if (!loggedFragLoad) {
            loggedFragLoad = true;
            console.info(
              `[player-timing] first_frag_loading=${(performance.now() - t0).toFixed(1)}ms sn=${data?.frag?.sn ?? "?"}`
            );
          }
        });
        hls.on(Hls.Events.FRAG_LOADED, (_ev, data) => {
          if (!loggedFragLoaded) {
            loggedFragLoaded = true;
            console.info(
              `[player-timing] first_frag_loaded=${(performance.now() - t0).toFixed(1)}ms sn=${data?.frag?.sn ?? "?"}`
            );
          }
        });
        hls.on(Hls.Events.LEVEL_UPDATED, () => {
          if (!isDvrLive || jumpedToLiveEdge) return;
          if (videoEl.seekable && videoEl.seekable.length > 0) {
            const end = videoEl.seekable.end(videoEl.seekable.length - 1);
            const start = videoEl.seekable.start(0);
            if (end - start > 15 && videoEl.currentTime < end - 30) {
              videoEl.currentTime = Math.max(start, end - 4);
              jumpedToLiveEdge = true;
              console.info(`[player-timing] dvr_edge_jump=${(performance.now() - t0).toFixed(1)}ms`);
            }
          }
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || !hls) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
            networkRetries += 1;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
            mediaRecovered = true;
            hls.recoverMediaError();
            return;
          }
          hls.destroy();
          onErrorRef.current?.("No se pudo reproducir el flujo HLS en el visor interno.");
        });
      } else if (videoEl.canPlayType("application/vnd.apple.mpegurl")) {
        videoEl.src = url;
        videoEl.playbackRate = playbackRate;
        videoEl.play().catch(() => {});
      } else {
        onErrorRef.current?.("El visor interno no soporta reproducción HLS.");
      }
    } else {
      videoEl.src = url;
      videoEl.playbackRate = playbackRate;
      videoEl.play().catch(() => {});
    }

    return () => {
      videoEl.removeEventListener("loadeddata", onLoadedDataTiming);
      videoEl.removeEventListener("playing", onPlayingTiming);
      if (hls) {
        hls.destroy();
      }
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
    };
  }, [url, isHls, isLive, isDvrLive]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, url]);
}
