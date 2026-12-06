import assert from "node:assert/strict";
import test from "node:test";
import {createRecordingNetworkTrace} from "./recording-network-trace.mjs";
import {allowsRecordingRequest, playbackCdnHost} from "./recording-network-policy.mjs";

const songId = "45ee69c4-412d-420c-9777-2fdbf6322597";
const request = (url, type) => ({url: () => url, resourceType: () => type});

test("distinguishes play-time song media denials from other failed requests", () => {
  const trace = createRecordingNetworkTrace(songId);
  const song = request(`https://cdn1.suno.ai/${songId}.mp3`, "fetch");
  trace.record(song, {status: 403});
  trace.beginPlayback();
  trace.record(request("https://cdn1.suno.ai/warmup.wav", "media"), {status: 403});
  trace.record(request(`https://studio-api.suno.ai/clip/${songId}`, "xhr"), {status: 403});
  assert.equal(trace.hasSongMediaDenial(), false);
  trace.record(song, {status: 429});
  assert.equal(trace.hasSongMediaDenial(), true);
  assert.deepEqual(trace.snapshot().network[0], {
    phase: "play", host: "cdn1.suno.ai", type: "fetch", kind: "media",
    songMatch: true, status: 429, error: undefined, format: undefined, worker: false, count: 1,
  });
});

test("network trace redacts URLs and request error details", () => {
  const trace = createRecordingNetworkTrace(songId);
  trace.beginPlayback();
  const stream = request(`https://cdn1.suno.ai/stream?clip=${songId}&secret=signed-value`, "fetch");
  trace.record(stream, {status: 206, contentType: "audio/mpeg"});
  trace.record(stream, {failure: "net::ERR_CONNECTION_RESET"});
  trace.record(stream, {failure: "Unexpected signed-value"});
  trace.record(request("https://suno.ai.example.com/path", "script"), {status: 403});
  const result = trace.snapshot();
  assert.equal(result.network.length, 3);
  assert.ok(result.network.every((entry) => entry.songMatch));
  assert.ok(result.network.some((entry) => entry.error === "net::ERR_CONNECTION_RESET"));
  assert.ok(result.network.some((entry) => entry.error === "network_error"));
  assert.ok(result.network.some((entry) => entry.status === 206 && entry.format === "media"));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${songId}|signed-value|example\\.com|https://`));
});

test("trace output is bounded and keeps a target media denial above ancillary requests", () => {
  const trace = createRecordingNetworkTrace(songId);
  trace.beginPlayback();
  for (let id = 0; id < 100; id++) {
    trace.record(request(`https://cdn${id}.suno.ai/warmup.wav`, "media"), {status: 403});
  }
  const song = request(`https://cdn1.suno.ai/${songId}.mp3`, "media");
  trace.record(song, {status: 403});
  trace.record(song, {status: 403});
  const {network, omitted} = trace.snapshot();
  assert.equal(network.length, 16);
  assert.equal(network[0].songMatch, true);
  assert.equal(network[0].count, 2);
  assert.equal(omitted, 85);
});

test("records local egress blocks separately without logging arbitrary external hosts", () => {
  const trace = createRecordingNetworkTrace(songId);
  trace.recordBlocked("https://js.hcaptcha.com/api.js", "script");
  trace.recordBlocked("https://analytics.example.com/id?secret", "fetch");
  trace.recordBlocked("https://analytics-two.example.com/id", "fetch");
  trace.beginPlayback();
  trace.recordBlocked("wss://socket.suno.com/music?secret", "websocket");
  trace.recordBlocked("https://analytics.example.com/cover.jpg", "image");
  assert.deepEqual(trace.snapshot().blocked, [
    {phase: "load", host: "hcaptcha", type: "script", count: 1},
    {phase: "load", host: "external", type: "fetch", count: 2},
    {phase: "play", host: "socket.suno.com", type: "websocket", count: 1},
  ]);
  assert.equal(trace.hasSongMediaDenial(), false);
});

test("only the same-origin Suno worker can read from the exact playback CDN", () => {
  const origin = "https://suno.com";
  const media = `https://${playbackCdnHost}/stream`;
  const allowed = (url, method = "GET", owner = `${origin}/worker.js`) =>
    allowsRecordingRequest({
      url: () => url,
      method: () => method,
      serviceWorker: () => owner && {url: () => owner},
    }, origin);

  assert.equal(allowed(media), true);
  assert.equal(allowed(media, "POST"), false);
  assert.equal(allowed(media, "GET", null), false);
  assert.equal(allowed(media, "GET", "https://other.suno.com/worker.js"), false);
  assert.equal(allowed("https://another.cloudfront.net/stream"), false);
  assert.equal(allowed(`https://${playbackCdnHost}.example.net/stream`), false);
  assert.equal(allowed(`https://${playbackCdnHost}:8443/stream`), false);
  assert.equal(allowed("https://cdn.suno.ai/stream", "GET", null), true);
});
