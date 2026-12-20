import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface KickLiveThumbProps {
  src?: string;
  fallbackSrc: string;
  tick: number;
  alt: string;
  className?: string;
  onAllFailed?: () => void;
}

/**
 * Fetches live Kick thumbnails with `cache: "no-store"` (and Rust proxy fallback)
 * without mutating query parameters, since Kick's `web.kick.com` thumbnail endpoint
 * rejects extra parameters like `&t=` with 400 Bad Request.
 */
export function KickLiveThumb({
  src,
  fallbackSrc,
  tick,
  alt,
  className,
  onAllFailed,
}: KickLiveThumbProps) {
  const [displaySrc, setDisplaySrc] = useState<string>(src || fallbackSrc);
  const blobUrlRef = useRef<string | null>(null);
  const activeSrcRef = useRef<string | undefined>(src);

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const srcChanged = activeSrcRef.current !== src;
    activeSrcRef.current = src;

    if (srcChanged && blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }

    if (!src) {
      setDisplaySrc(fallbackSrc);
      return;
    }

    if (srcChanged) {
      setDisplaySrc(src);
    }

    let cancelled = false;

    const loadFresh = async () => {
      let blob: Blob | null = null;
      const isKickOrigin = src.includes("kick.com");
      if (!isKickOrigin) {
        try {
          const res = await fetch(src, { cache: "no-store" });
          if (res.ok) {
            const b = await res.blob();
            if (b.size > 0) blob = b;
          }
        } catch {
          // Fallback to Rust proxy below
        }
      }

      if (!blob && !cancelled) {
        try {
          const buf = await invoke<ArrayBuffer>("proxy_media_bytes", {
            url: src,
            rangeStart: null,
            rangeEnd: null,
          });
          if (buf && buf.byteLength > 0) {
            const mime = src.includes(".webp") ? "image/webp" : "image/jpeg";
            blob = new Blob([buf], { type: mime });
          }
        } catch {
          // Ignore, handled below
        }
      }

      if (cancelled) return;

      if (blob) {
        const nextUrl = URL.createObjectURL(blob);
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
        }
        blobUrlRef.current = nextUrl;
        setDisplaySrc(nextUrl);
      } else if (!blobUrlRef.current) {
        setDisplaySrc(fallbackSrc);
      }
    };

    loadFresh();

    return () => {
      cancelled = true;
    };
  }, [src, tick, fallbackSrc]);

  return (
    <img
      src={displaySrc || fallbackSrc}
      alt={alt}
      className={className}
      onError={() => {
        if (displaySrc !== fallbackSrc && fallbackSrc) {
          setDisplaySrc(fallbackSrc);
        } else {
          onAllFailed?.();
        }
      }}
    />
  );
}
