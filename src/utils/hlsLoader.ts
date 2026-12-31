import { invoke } from "@tauri-apps/api/core";
import { Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext, LoaderStats } from "hls.js";
import { consumePreloadedBytes } from "./livePreloadCache";

export class TauriHlsLoader implements Loader<LoaderContext> {
  context: LoaderContext | null = null;
  stats: LoaderStats;
  private aborted = false;

  constructor(_config: any) {
    this.stats = {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };
  }

  destroy(): void {
    this.aborted = true;
    this.context = null;
  }

  abort(): void {
    this.aborted = true;
    this.stats.aborted = true;
  }

  load(
    context: LoaderContext,
    _config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    this.context = context;
    this.aborted = false;
    const now = performance.now();
    this.stats = {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: now, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 },
    };

    const preloaded = !context.rangeEnd ? consumePreloadedBytes(context.url) : null;
    if (preloaded) {
      const end = performance.now();
      this.stats.loading.first = end;
      this.stats.loading.end = end;
      this.stats.loaded = preloaded.byteLength;
      this.stats.total = preloaded.byteLength;
      const data =
        context.responseType === "text" || context.responseType === ""
          ? new TextDecoder("utf-8").decode(preloaded)
          : preloaded;
      callbacks.onSuccess(
        { url: context.url, data, code: 200 },
        this.stats,
        context,
        null
      );
      return;
    }

    invoke<ArrayBuffer>("proxy_media_bytes", {
      url: context.url,
      rangeStart: context.rangeEnd ? (context.rangeStart ?? 0) : null,
      rangeEnd: context.rangeEnd ? context.rangeEnd - 1 : null,
    })
      .then((buf) => {
        if (this.aborted) return;
        const end = performance.now();
        this.stats.loading.first = end;
        this.stats.loading.end = end;
        this.stats.loaded = buf.byteLength;
        this.stats.total = buf.byteLength;

        const data =
          context.responseType === "text" || context.responseType === ""
            ? new TextDecoder("utf-8").decode(buf)
            : buf;

        callbacks.onSuccess(
          { url: context.url, data, code: 200 },
          this.stats,
          context,
          null
        );
      })
      .catch((err) => {
        if (this.aborted) return;
        callbacks.onError(
          { code: 0, text: typeof err === "string" ? err : err?.message || "Error al cargar medio" },
          context,
          null,
          this.stats
        );
      });
  }
}
