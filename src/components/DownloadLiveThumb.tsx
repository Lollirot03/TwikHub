import { useEffect, useState } from "react";
import { KickLiveThumb } from "./KickLiveThumb";

interface DownloadLiveThumbProps {
  thumbnailUrl?: string;
  channelLogin?: string;
  channelName?: string;
  platform?: string;
  isLiveTracking: boolean;
  isFinished: boolean;
  liveTick: number;
  className?: string;
}

/**
 * Renders the download thumbnail and refreshes it periodically when recording/tracking
 * a live stream or an in-progress VOD.
 */
export function DownloadLiveThumb({
  thumbnailUrl,
  channelLogin,
  channelName,
  platform,
  isLiveTracking,
  isFinished,
  liveTick,
  className,
}: DownloadLiveThumbProps) {
  const [useFallback, setUseFallback] = useState(false);
  const [hidden, setHidden] = useState(false);

  const normalizedPlatform = (platform || "twitch").toLowerCase();
  const rawLogin = (channelLogin || channelName || "").trim().replace(/^@+/, "").toLowerCase();
  const validLogin = rawLogin && !/\s/.test(rawLogin) ? rawLogin : "";

  const shouldRefreshLive = !isFinished && isLiveTracking;

  useEffect(() => {
    setUseFallback(false);
    setHidden(false);
  }, [thumbnailUrl, isFinished, isLiveTracking]);

  if (shouldRefreshLive && normalizedPlatform === "kick" && thumbnailUrl) {
    return (
      <KickLiveThumb
        src={thumbnailUrl}
        fallbackSrc={thumbnailUrl}
        tick={liveTick}
        alt=""
        className={className}
      />
    );
  }

  const twitchLiveUrl =
    shouldRefreshLive && normalizedPlatform !== "kick" && validLogin
      ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${validLogin}-640x360.jpg?t=${liveTick}`
      : undefined;

  const activeSrc = !useFallback && twitchLiveUrl ? twitchLiveUrl : thumbnailUrl;

  if (!activeSrc || hidden) {
    return null;
  }

  return (
    <img
      src={activeSrc}
      alt=""
      className={className}
      onError={() => {
        if (!useFallback && twitchLiveUrl && thumbnailUrl && activeSrc !== thumbnailUrl) {
          setUseFallback(true);
        } else {
          setHidden(true);
        }
      }}
    />
  );
}
