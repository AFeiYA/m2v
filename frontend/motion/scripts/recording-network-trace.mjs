import {playbackCdnHost, sunoHost} from "./recording-network-policy.mjs";

const isPlaybackHost = (host) => sunoHost.test(host) || host === playbackCdnHost;
const mediaPath = /\.(?:mp3|wav|aac|m4a|ogg|opus|mp4|webm|m3u8|m4s)$/i;
const mediaContentType = /^(?:audio\/|video\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)(?:;|$))/i;
const denialStatuses = [401, 403, 429];
const externalHostGroups = [
  [/(^|\.)hcaptcha\.com$/, "hcaptcha"],
  [/^challenges\.cloudflare\.com$/, "cloudflare_challenge"],
  [/^accounts\.google\.com$/, "google_accounts"],
  [/^js\.stripe\.com$/, "stripe"],
];
const playbackRequestTypes = ["script", "fetch", "xhr", "media", "document", "websocket"];

function responseFormat(contentType) {
  const mime = contentType.toLowerCase().split(";")[0].trim();
  if (mediaContentType.test(mime)) return "media";
  if (mime.includes("json")) return "json";
  if (mime === "text/html") return "html";
  if (mime === "application/octet-stream") return "binary";
  return mime ? "other" : undefined;
}

export function createRecordingNetworkTrace(songId) {
  const entries = new Map();
  const blocked = new Map();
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
      if (url.protocol !== "https:" || !isPlaybackHost(url.hostname) || url.hostname.length > 80) return;

      const type = request.resourceType();
      const format = responseFormat(contentType);
      const media = type === "media" || format === "media" || url.hostname === playbackCdnHost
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
      const worker = Boolean(request.serviceWorker?.());
      const entry = {phase, host: url.hostname, type, kind, songMatch, status, error, format, worker};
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
    recordBlocked(value, type) {
      const url = new URL(value);
      if (!["https:", "wss:"].includes(url.protocol) || !playbackRequestTypes.includes(type)) return;
      const host = isPlaybackHost(url.hostname) && url.hostname.length <= 80
        ? url.hostname : externalHostGroups.find(([pattern]) => pattern.test(url.hostname))?.[1] ?? "external";
      const entry = {phase, host, type};
      const key = JSON.stringify(entry);
      const previous = blocked.get(key);
      if (previous) previous.count++;
      else if (blocked.size < 16) blocked.set(key, {...entry, count: 1});
    },
    snapshot() {
      const priority = ({phase, songMatch, kind, status, error}) =>
        (songMatch ? 8 : 0) + (error || status >= 400 ? 4 : 0)
        + (kind === "media" || kind === "document" ? 2 : 0) + (phase === "play" ? 1 : 0);
      const network = [...entries.values()].sort((a, b) => priority(b) - priority(a)).slice(0, 16);
      return {network, blocked: [...blocked.values()], omitted: dropped + entries.size - network.length};
    },
  };
}
