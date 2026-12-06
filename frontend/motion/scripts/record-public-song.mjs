// Run in the staging worker. Capture only the sound produced by this browser.
import {execFile, spawn} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {promisify} from "node:util";
import {chromium} from "playwright-core";
import {createRecordingNetworkTrace} from "./recording-network-trace.mjs";
import {allowsRecordingRequest, playbackCdnHost, resolverRules} from "./recording-network-policy.mjs";

const exec = promisify(execFile);
const [songUrl, destination, executablePath, seconds, trial] = process.argv.slice(2);
const limit = Number(seconds);
const songPath = /^\/song\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const diagnostics = {mediaDenied: 0, mediaFailed: 0, scriptsBlocked: 0, scriptsFailed: 0, pageErrors: 0};
let trace = {};

class RecordingError extends Error {}
const fail = (code) => { throw new RecordingError(code); };

function isMediaRequest(request) {
  const type = request.resourceType();
  // MediaSource may fetch audio segments as data requests.
  return type === "media" || (["fetch", "xhr"].includes(type)
    && /^cdn\d*\.suno\.ai$/.test(new URL(request.url()).hostname));
}

function begin(command, args, env, stdio) {
  const child = spawn(command, args, {env, stdio});
  const done = new Promise((resolve) => {
    child.once("error", () => resolve(-1));
    child.once("exit", (code) => resolve(code ?? -1));
  });
  return {child, done};
}

async function stop(process) {
  if (!process) return;
  process.child.kill("SIGTERM");
  if (await Promise.race([process.done, delay(1500, null)]) === null) {
    process.child.kill("SIGKILL");
  }
}

async function waitForAudioServer(env) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      await exec("pactl", ["info"], {env, timeout: 1000});
      return;
    } catch {
      await delay(150);
    }
  }
  fail("runtime");
}

async function checkRecording(path, expected, env) {
  const {stdout} = await exec("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path,
  ], {env, timeout: 5000});
  const actual = Number(stdout.trim());
  if (!Number.isFinite(actual) || actual < expected - 0.5 || actual > expected + 18) fail("audio");
  const {stderr} = await exec("ffmpeg", [
    "-hide_banner", "-i", path, "-af", "volumedetect", "-f", "null", "-",
  ], {env, timeout: 12000});
  const level = Number(/max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(stderr)?.[1]);
  if (!Number.isFinite(level) || level < -55) fail("audio");
}

async function record() {
  const target = new URL(songUrl);
  if (target.origin !== "https://suno.com" || !songPath.test(target.pathname)
      || target.search || target.hash || !Number.isInteger(limit) || limit > 480 || limit < 1) fail("page");

  const home = await mkdtemp(join(tmpdir(), "m2v-audio-"));
  const socket = join(home, "pulse.sock");
  const env = {...process.env, HOME: home, XDG_CONFIG_HOME: home, XDG_RUNTIME_DIR: home,
    PULSE_SERVER: `unix:${socket}`, PULSE_SINK: "fovea"};
  const network = createRecordingNetworkTrace(target.pathname.split("/").pop());
  const fixtureProbeUrl = "https://recording-fixture.invalid/blocked";
  let fixtureProbeBlocked = false;
  let pulse, encoder, browser, page;
  try {
    pulse = begin("pulseaudio", [
      "--daemonize=no", "--exit-idle-time=-1", "--use-pid-file=no", "-n",
      "--load=module-null-sink sink_name=fovea rate=44100 channels=2",
      `--load=module-native-protocol-unix socket=${socket}`,
    ], env, "ignore");
    await waitForAudioServer(env);
    browser = await chromium.launch({
      executablePath, env, timeout: 12000, headless: true,
      ignoreDefaultArgs: ["--mute-audio"],
      args: ["--disable-background-networking", "--disable-extensions",
        `--host-resolver-rules=${resolverRules}`],
    });
    // The song player can serve its stream through a same-origin service worker.
    // BrowserContext routing also filters network requests made by that worker.
    const context = await browser.newContext({serviceWorkers: "allow", acceptDownloads: false, locale: "en-US"});
    await context.route("**/*", (route) => {
      const request = route.request();
      if (!allowsRecordingRequest(request, target.origin)) {
        if (trial === "--test-tone" && request.url() === fixtureProbeUrl) fixtureProbeBlocked = true;
        if (request.resourceType() === "script") diagnostics.scriptsBlocked++;
        network.recordBlocked(request.url(), request.resourceType());
        return route.abort();
      }
      return ["image", "font"].includes(request.resourceType()) ? route.abort() : route.continue();
    });
    await context.routeWebSocket(/.*/, (ws) => {
      network.recordBlocked(ws.url(), "websocket");
      return ws.close();
    });
    if (trial === "--test-tone") {
      const tone = join(home, "tone.webm");
      const warmup = join(home, "warmup.wav");
      await exec("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:a", "libopus", tone,
      ], {env, timeout: 5000});
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100", "-t", "0.09", warmup],
        {env, timeout: 5000});
      const silence = (await readFile(warmup)).toString("base64");
      const workerUrl = new URL("/recording-fixture-worker.js", target).href;
      const streamUrl = new URL("/recording-fixture-stream", target).href;
      const audioUrl = `https://${playbackCdnHost}/recording-fixture-audio`;
      const audio = await readFile(tone);
      await context.route(audioUrl, (route) => {
        if (!allowsRecordingRequest(route.request(), target.origin)) return route.abort();
        return route.fulfill({
          contentType: "audio/webm", body: audio, headers: {"Access-Control-Allow-Origin": target.origin},
        });
      });
      await context.route(streamUrl, (route) => route.fulfill({status: 404}));
      await context.route(workerUrl, (route) => route.fulfill({contentType: "text/javascript", body: `
        self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
        self.addEventListener('fetch', event => {
          if (event.request.url !== '${streamUrl}') return;
          event.respondWith((async () => {
            const blocked = await fetch('${fixtureProbeUrl}', {mode: 'no-cors'}).then(() => false, () => true);
            return blocked ? fetch('${audioUrl}') : new Response('', {status: 502});
          })());
        });
      `}));
      await context.route(songUrl, (route) => route.fulfill({contentType: "text/html", body: `
        <button aria-label="Play" style="opacity:0"></button>
        <button id="song-play">Play</button>
        <div aria-label="Playback progress"></div>
        <audio preload="auto" src="data:audio/wav;base64,${silence}"></audio>
        <audio id="song-audio"></audio>
        <dialog aria-labelledby="invitation">
          <h1 id="invitation">Join Test Artist on Suno</h1>
          <button onclick="this.closest('dialog').close()">Close</button>
        </dialog>
        <script>
          const warmup = document.querySelector('audio');
          const song = document.getElementById('song-audio');
          navigator.serviceWorker.register('${workerUrl}');
          const media = new MediaSource();
          const opened = new Promise(resolve => media.addEventListener('sourceopen', resolve, {once: true}));
          song.src = URL.createObjectURL(media);
          document.getElementById('song-play').onclick = async () => {
            warmup.play();
            await opened;
            const bytes = await (await fetch('${streamUrl}')).arrayBuffer();
            const buffer = media.addSourceBuffer('audio/webm; codecs="opus"');
            buffer.addEventListener('updateend', () => {
              media.endOfStream();
              song.play();
            }, {once: true});
            buffer.appendBuffer(bytes);
          };
          document.querySelector('dialog').showModal();
        </script>
      `}));
    }
    page = await context.newPage();
    page.on("pageerror", () => { diagnostics.pageErrors++; });
    context.on("response", (response) => {
      const type = response.request().resourceType();
      if (isMediaRequest(response.request()) && [401, 403, 429].includes(response.status())) diagnostics.mediaDenied++;
      if (type === "script" && response.status() >= 400) diagnostics.scriptsFailed++;
      network.record(response.request(), {status: response.status(), contentType: response.headers()["content-type"]});
    });
    context.on("requestfailed", (request) => {
      if (isMediaRequest(request)) diagnostics.mediaFailed++;
      network.record(request, {failure: request.failure()?.errorText ?? "network_error"});
    });
    await page.addInitScript(() => {
      // The page can play a sub-second warm-up clip before starting the song.
      // Wait for a real track to advance, then pin it so autoplay cannot switch songs.
      const candidates = new Set();
      const attempted = new Set();
      let selected;
      let source;
      let ended = false;
      let armed = false;
      function observeStart(event) {
        if (armed && !selected && event.target instanceof HTMLMediaElement) candidates.add(event.target);
      }
      document.addEventListener("playing", observeStart, true);
      // Some web players create an Audio element without mounting it in the DOM.
      const originalPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) {
        if (armed && !selected) {
          attempted.add(this);
          this.addEventListener("playing", observeStart, {once: true});
        }
        return Reflect.apply(originalPlay, this, args);
      };
      window.foveaArmPlayback = () => { armed = true; };
      window.foveaPlaybackDiagnostics = () => {
        const tracks = new Set([...(selected ? [selected] : []), ...attempted, ...document.querySelectorAll("audio, video")]);
        return Array.from(tracks).slice(0, 4).map((track) => ({
          source: track.currentSrc.startsWith("blob:") ? "blob"
            : track.currentSrc.startsWith("data:") ? "data" : track.currentSrc ? "url" : "empty",
          attempted: attempted.has(track), paused: track.paused,
          hasSrc: Boolean(track.getAttribute("src") || track.querySelector('source[src]:not([src=""])')),
          readyState: track.readyState, networkState: track.networkState,
          mediaError: track.error?.code ?? 0,
          positionMs: Math.round(track.currentTime * 1000),
          durationMs: Number.isFinite(track.duration) ? Math.round(track.duration * 1000) : null,
        }));
      };
      window.foveaPlayback = () => {
        if (!selected && armed) {
          // Include mounted media in case the site swaps handlers during hydration.
          const media = [...candidates, ...document.querySelectorAll("audio, video")];
          selected = media.find((track) => !track.paused && !track.muted && track.volume > 0
            && Number.isFinite(track.duration) && track.duration >= 1 && track.currentTime > 0.02);
          if (selected) {
            source = selected.currentSrc;
            selected.addEventListener("ended", () => { ended = true; }, {once: true});
          }
        }
        return selected && ({
          position: selected.currentTime, duration: selected.duration, ended,
          replaced: selected.currentSrc !== source,
        });
      };
    });
    try {
      const navigation = {waitUntil: "domcontentloaded", timeout: 15000};
      function checkPage(response) {
        const location = new URL(page.url());
        if (!response?.ok() || location.origin !== target.origin
            || location.pathname.toLowerCase() !== target.pathname.toLowerCase()) fail("page");
      }
      checkPage(await page.goto(songUrl, navigation));
      const playerWorker = await page.waitForFunction(async () => {
        const workers = navigator.serviceWorker;
        if (workers?.controller) return "controlled";
        return (await workers?.getRegistration())?.active?.state === "activated" ? "active" : null;
      }, undefined, {timeout: 4500}).catch(() => null);
      if (playerWorker) {
        const state = await playerWorker.jsonValue();
        await playerWorker.dispose();
        // A newly installed worker may control only subsequent navigations.
        if (state === "active") checkPage(await page.reload(navigation));
      }
    } catch {
      fail("page");
    }
    const playButtons = page.getByRole("button", {name: /^Play(?: track| song)?$/i}).filter({visible: true});
    const inviteClose = page.getByRole("dialog").filter({
      has: page.getByRole("heading", {name: /^Join .+ on Suno$/i}),
    }).getByRole("button", {name: "Close", exact: true});
    async function closeOptionalInvite() {
      if (await inviteClose.isVisible()) await inviteClose.click({timeout: 3000});
    }
    try {
      await Promise.race([
        playButtons.first().waitFor({state: "visible", timeout: 12000}),
        inviteClose.waitFor({state: "visible", timeout: 12000}),
      ]);
      await closeOptionalInvite();
      await playButtons.first().waitFor({state: "visible", timeout: 5000});
    } catch {
      fail("play_controls");
    }
    // The server-rendered Play button may be visible before its click handler
    // has been wired up. Give the actual player time to mount before recording.
    await page.waitForFunction(() => document.querySelector('[aria-label="Playback progress"]')
        && [...document.querySelectorAll("audio")].some((audio) => audio.readyState >= 2),
      undefined, {timeout: 5000}).catch(() => {});
    // The UI can mount before Suno finishes choosing its stream transport.
    // Let that bootstrap finish before clicking Play in a cold browser.
    if (trial !== "--test-tone") await delay(6500);

    encoder = begin("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "pulse", "-sample_rate", "44100", "-channels", "2", "-i", "fovea.monitor",
      "-progress", "pipe:1", "-t", String(limit + 18), "-c:a", "libmp3lame", "-b:a", "256k", destination,
    ], env, ["pipe", "pipe", "ignore"]);
    encoder.child.stdin.on("error", () => {});
    const started = await Promise.race([
      new Promise((resolve) => encoder.child.stdout.on("data", (data) => {
        if (data.toString().includes("out_time")) resolve(true);
      })), encoder.done.then(() => false), delay(6000, false),
    ]);
    if (!started) fail("runtime");
    try {
      await closeOptionalInvite();
      const labeled = playButtons.filter({hasText: /^\s*Play\s*$/i});
      const play = (await labeled.count() ? labeled : playButtons).first();
      await page.evaluate(() => window.foveaArmPlayback());
      network.beginPlayback();
      await play.click({timeout: 5000});
    } catch {
      fail("play_click");
    }

    let lastPosition = 0;
    let lastAdvance = Date.now();
    let expected;
    const deadline = Date.now() + (limit + 12) * 1000;
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => window.foveaPlayback?.()).catch(() => null);
      if (state?.duration > limit) fail("duration");
      if (state?.position > lastPosition + 0.04) {
        lastPosition = state.position;
        lastAdvance = Date.now();
      }
      if (state?.ended && state.duration > 0 && lastPosition >= state.duration - 0.3) {
        expected = state.duration;
        break;
      }
      if (state?.replaced || encoder.child.exitCode !== null) fail("interrupted");
      if (Date.now() - lastAdvance > 10000) {
        fail(lastPosition ? "interrupted" : network.hasSongMediaDenial() ? "media_denied" : "play_start");
      }
      await delay(200);
    }
    if (!expected) fail("interrupted");
    if (trial === "--test-tone" && !fixtureProbeBlocked) fail("runtime");
    encoder.child.stdin.end("q\n");
    if (await Promise.race([encoder.done, delay(5000, -1)]) !== 0) fail("audio");
    await checkRecording(destination, expected, env);
  } catch (error) {
    trace = network.snapshot();
    trace.browserVersion = browser?.version();
    if (page && !page.isClosed()) {
      const playback = await Promise.race([
        page.evaluate(() => ({
          player: window.foveaPlaybackDiagnostics?.(),
          serviceWorkerControlled: Boolean(navigator.serviceWorker?.controller),
          mse: Object.fromEntries([
            ["aac", 'audio/mp4; codecs="mp4a.40.2"'],
            ["mp3", "audio/mpeg"],
            ["opus", 'audio/webm; codecs="opus"'],
          ].map(([name, mime]) => [name, window.MediaSource?.isTypeSupported(mime) ?? false])),
        })).catch(() => ({})),
        delay(750, {}),
      ]);
      Object.assign(trace, playback);
    }
    throw error;
  } finally {
    await Promise.allSettled([stop(encoder), browser?.close()]);
    await stop(pulse);
    await rm(home, {recursive: true, force: true});
  }
}

try {
  await record();
} catch (error) {
  console.log(JSON.stringify({error: error instanceof RecordingError ? error.message : "runtime", diagnostics, trace}));
  process.exitCode = 1;
}
