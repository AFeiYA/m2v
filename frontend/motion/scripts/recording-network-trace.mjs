const sunoHost = /^(?:[a-z0-9-]+\.)*suno\.(com|ai)$/;
const mediaPath = /\.(?:mp3|wav|aac|m4a|ogg|opus|mp4|webm|m3u8|m4s)$/i;
const denialStatuses = [401, 403, 429];

export function createRecordingNetworkTrace(songId) {
  const entries = new Map();
  const songPattern = new RegExp(`(?:^|[^0-9a-f])${songId}(?:$|[^0-9a-f])`, "i");
  let phase = "load";
  let songMediaDenied = false;
  let dropped = 0;

  return {
    beginPlayback() {
      phase = "play";
    },
    record(request, {status, contentType = "", failure}) {
      const url = new URL(request.url());
      if (url.protocol !== "https:" || !sunoHost.test(url.hostname) || url.hostname.length > 80) return;

      const type = request.resourceType();
      const media = type === "media" || /^(?:audio|video)\//i.test(contentType)
        || mediaPath.test(url.pathname);
      const fetch = type === "fetch" || type === "xhr";
      if (!media && !fetch && type !== "document" && !(type === "script" && (failure || status >= 400))) return;
      const songMatch = songPattern.test(url.pathname)
        || [...url.searchParams.values()].some((value) => songPattern.test(value));
      const kind = media ? "media" : fetch ? "fetch" : type;
      const error = failure && (/^net::ERR_[A-Z0-9_]{1,48}$/.test(failure) ? failure : "network_error");
      if (phase === "play" && kind === "media" && songMatch && denialStatuses.includes(status)) {
        songMediaDenied = true;
      }
      const entry = {phase, host: url.hostname, type, kind, songMatch, status, error};
      const key = JSON.stringify(entry);
      const previous = entries.get(key);
      if (previous) {
        previous.count++;
      } else if (entries.size < 64 || (songMatch && entries.size < 80)) {
        entries.set(key, {...entry, count: 1});
      } else {
        dropped++;
      }
    },
    hasSongMediaDenial() {
      return songMediaDenied;
    },
    snapshot() {
      const priority = ({phase, songMatch, kind, status, error}) =>
        (songMatch ? 8 : 0) + (error || status >= 400 ? 4 : 0)
        + (kind === "media" || kind === "document" ? 2 : 0) + (phase === "play" ? 1 : 0);
      const network = [...entries.values()].sort((a, b) => priority(b) - priority(a)).slice(0, 16);
      return {network, omitted: dropped + entries.size - network.length};
    },
  };
}
