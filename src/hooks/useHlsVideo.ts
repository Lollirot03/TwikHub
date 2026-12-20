import { RefObject, useEffect, useRef } from "react";
import Hls from "hls.js";
import { TauriHlsLoader } from "../utils/hlsLoader";

interface UseHlsVideoOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  url: string | null;
  isHls: boolean;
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

    if (isHls) {
      if (Hls.isSupported()) {
        hls = new Hls({
          loader: TauriHlsLoader as any,
          enableWorker: false,
          lowLatencyMode: true,
        });
        hls.loadSource(url);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          videoEl.playbackRate = playbackRate;
          videoEl.play().catch(() => {});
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
      if (hls) {
        hls.destroy();
      }
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
    };
  }, [url, isHls]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, url]);
}
