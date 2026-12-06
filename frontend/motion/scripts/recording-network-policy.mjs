export const sunoHost = /^(?:[a-z0-9-]+\.)*suno\.(com|ai)$/;
// Suno's player fetches signed audio ranges from this specific distribution.
export const playbackCdnHost = "d2lwuy8qc234o3.cloudfront.net";
export const resolverRules = "MAP * ~NOTFOUND, EXCLUDE suno.com, EXCLUDE *.suno.com, "
  + `EXCLUDE suno.ai, EXCLUDE *.suno.ai, EXCLUDE ${playbackCdnHost}`;

export function allowsRecordingRequest(request, songOrigin) {
  const target = new URL(request.url());
  if (target.protocol === "blob:") return target.origin === songOrigin;
  if (target.protocol !== "https:" || target.port || target.username || target.password) return false;
  if (sunoHost.test(target.hostname)) return true;
  if (target.hostname !== playbackCdnHost || request.method() !== "GET") return false;
  const worker = request.serviceWorker();
  return Boolean(worker && new URL(worker.url()).origin === songOrigin);
}
