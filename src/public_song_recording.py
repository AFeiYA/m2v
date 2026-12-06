"""Capture authorized public song playback in the staging Space."""
from __future__ import annotations

from html import unescape
import json
import logging
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time
from urllib.parse import urljoin, urlsplit

import requests

from src.suno_fetch import SunoSong, _clean_lyrics, _extract_clip_from_rsc


STAGING_SPACE = "lucazhou/suno2mv-api-staging"
ROOT = Path(__file__).resolve().parents[1]
SONG_PATH = re.compile(r"/song/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/?", re.I)
SHARE_PATH = re.compile(r"/s/[A-Za-z0-9_-]{4,64}/?")
PAGE_LIMIT = 8 * 1024 * 1024
MAX_CAPTURE_SECONDS = 8 * 60
log = logging.getLogger("m2v")


def is_enabled() -> bool:
    return os.environ.get("SPACE_ID", "").lower() == STAGING_SPACE


async def require_slot(db) -> None:
    """Check capacity while the caller holds the shared admission lock."""
    from fastapi import HTTPException
    from sqlalchemy import select

    from src.alignment_execution import now
    from src.models import AlignmentExecution, Task, TaskStatus
    from src.version_lifecycle import live_task

    recording = (await db.execute(select(Task.id).join(
        AlignmentExecution, AlignmentExecution.task_id == Task.id,
    ).where(
        Task.config_snapshot["public_audio_recording"].as_boolean().is_(True),
        Task.status.in_([TaskStatus.PENDING, TaskStatus.PROCESSING]),
        AlignmentExecution.lease_until > now(),
        live_task(),
    ).limit(1))).scalar_one_or_none()
    if recording:
        raise HTTPException(429, "Cloud recording is busy. Wait for the current song to finish.")


def public_page_url(value: str) -> str:
    target = urlsplit(value.strip())
    if (target.scheme != "https" or target.netloc.lower() not in ("suno.com", "www.suno.com")
            or not (SONG_PATH.fullmatch(target.path) or SHARE_PATH.fullmatch(target.path))):
        raise ValueError("Enter a public Suno song or share link.")
    return f"https://suno.com{target.path.rstrip('/')}"


def fetch_public_song(value: str) -> SunoSong:
    """Read a song page reachable without an account, including Link Only songs."""
    url = public_page_url(value)
    deadline = time.monotonic() + 15
    with requests.Session() as session:
        session.trust_env = False
        for _ in range(5):
            with session.get(url, allow_redirects=False, stream=True, timeout=(5, 10)) as response:
                if response.is_redirect:
                    url = public_page_url(urljoin(url, response.headers["Location"]))
                    continue
                if response.status_code in (401, 403, 404):
                    raise ValueError("Use a Suno share link that opens without signing in.")
                if response.status_code != 200:
                    raise ValueError("This song page is not available to the staging server.")
                match = SONG_PATH.fullmatch(urlsplit(url).path)
                if not match:
                    raise ValueError("This share link did not resolve to a Suno song page.")
                body = bytearray()
                for block in response.iter_content(65536):
                    if time.monotonic() > deadline:
                        raise ValueError("The public song page took too long to load.")
                    body.extend(block)
                    if len(body) > PAGE_LIMIT:
                        raise ValueError("The song page was too large to read.")
                break
        else:
            raise ValueError("The share link redirected too many times.")

    song_id = match[1].lower()
    html = body.decode("utf-8", errors="replace")
    clip = _extract_clip_from_rsc(html) or {}
    if str(clip.get("id", "")).lower() != song_id:
        clip = {}
    # Suno's visibility flag governs discovery. The player still has to start
    # without credentials before the recording can succeed.
    metadata = clip.get("metadata") or {}
    prompt = str(metadata.get("prompt") or "")
    og_title = re.search(r'<meta\s+property="og:title"\s+content="([^"]*)"', html, re.I)
    return SunoSong(
        id=song_id,
        title=str(clip.get("title") or (unescape(og_title[1]) if og_title else "Suno song"))[:200],
        artist=str(clip.get("display_name") or clip.get("handle") or "")[:160],
        audio_url="",
        lyrics=_clean_lyrics(prompt),
        raw_prompt=prompt,
        tags="",
        duration=0.0,
        is_public=clip.get("is_public") is not False,
        raw_clip=clip,
    )


def _safe_network_row(row: dict, *, blocked: bool = False) -> dict:
    host = row.get("host")
    external = ("external", "hcaptcha", "cloudflare_challenge", "google_accounts", "stripe")
    if not isinstance(host, str) or len(host) > 80:
        return {}
    if (not re.fullmatch(r"(?:[a-z0-9-]+\.)*suno\.(?:com|ai)", host)
            and host != "d2lwuy8qc234o3.cloudfront.net" and not (blocked and host in external)):
        return {}
    safe = {"host": host}
    for key, values in {
        "phase": ("load", "play"),
        "type": ("document", "fetch", "xhr", "media", "script", "other", "websocket"),
        "kind": ("document", "fetch", "media", "script"),
        "format": ("media", "json", "html", "binary", "other"),
    }.items():
        if row.get(key) in values:
            safe[key] = row[key]
    status = row.get("status")
    if type(status) is int and 100 <= status <= 599:
        safe["status"] = status
    count = row.get("count")
    if type(count) is int and count > 0:
        safe["count"] = min(count, 999)
    for key in ("songMatch", "worker"):
        if type(row.get(key)) is bool:
            safe[key] = row[key]
    error = row.get("error")
    if isinstance(error, str) and re.fullmatch(r"net::ERR_[A-Z0-9_]{1,48}|network_error", error):
        safe["error"] = error
    return safe


def _safe_player_row(row: dict) -> dict:
    safe = {}
    if row.get("source") in ("blob", "data", "url", "empty"):
        safe["source"] = row["source"]
    for key in ("attempted", "paused", "hasSrc"):
        if type(row.get(key)) is bool:
            safe[key] = row[key]
    for key, high in (
        ("readyState", 4), ("networkState", 3), ("mediaError", 4),
        ("positionMs", 86_400_000), ("durationMs", 86_400_000),
    ):
        value = row.get(key)
        if type(value) is int and 0 <= value <= high:
            safe[key] = value
    return safe


def _safe_trace(trace) -> dict:
    if not isinstance(trace, dict):
        return {}
    safe = {}
    for key, limit, sanitize in (("network", 16, _safe_network_row), ("player", 4, _safe_player_row)):
        rows = trace.get(key)
        if isinstance(rows, list):
            safe[key] = [entry for row in rows[:limit] if isinstance(row, dict) and (entry := sanitize(row))]
    blocked = trace.get("blocked")
    if isinstance(blocked, list):
        safe["blocked"] = [
            entry for row in blocked[:16]
            if isinstance(row, dict) and (entry := _safe_network_row(row, blocked=True))
        ]
    mse = trace.get("mse")
    if isinstance(mse, dict):
        safe["mse"] = {key: mse[key] for key in ("aac", "mp3", "opus") if type(mse.get(key)) is bool}
    browser = trace.get("browserVersion")
    if isinstance(browser, str) and re.fullmatch(r"\d{1,4}(?:\.\d{1,6}){0,3}", browser):
        safe["browserVersion"] = browser
    if type(trace.get("serviceWorkerControlled")) is bool:
        safe["serviceWorkerControlled"] = trace["serviceWorkerControlled"]
    if type(trace.get("omitted")) is int:
        safe["omitted"] = min(max(trace["omitted"], 0), 999)
    return safe


def record_public_song(url: str, output: Path) -> None:
    """Record a clean browser session via its own Linux virtual audio device."""
    if not is_enabled():
        raise RuntimeError("Cloud song recording is only enabled in the staging Space.")
    target = public_page_url(url)
    if not SONG_PATH.fullmatch(urlsplit(target).path):
        raise RuntimeError("Recording requires a canonical public song page.")
    node = shutil.which("node")
    chromium = os.environ.get("CHROME_PATH") or shutil.which("chromium")
    if not node or not chromium or not all(shutil.which(tool) for tool in ("ffmpeg", "ffprobe", "pulseaudio", "pactl")):
        raise RuntimeError("Cloud recording tools are not ready in the staging Space.")
    # Do not expose application credentials to the browser or audio processes.
    env = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL") if key in os.environ}
    env["TMPDIR"] = str(output.parent)
    command = [
        node, str(ROOT / "frontend/motion/scripts/record-public-song.mjs"),
        target, str(output), chromium, str(MAX_CAPTURE_SECONDS),
    ]
    import fcntl

    with (Path(tempfile.gettempdir()) / "m2v-public-audio-recording.lock").open("ab") as slot:
        try:
            fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError("The previous recording is still closing. Please retry shortly.") from exc
        with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True, start_new_session=True) as recorder:
            try:
                stdout, _ = recorder.communicate(timeout=MAX_CAPTURE_SECONDS + 75)
            except subprocess.TimeoutExpired as exc:
                log.warning("Cloud recording failed: stage=worker_timeout")
                try:
                    os.killpg(recorder.pid, signal.SIGTERM)
                    recorder.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(recorder.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                raise RuntimeError("Playback took too long or stopped responding. Try again with a shorter song.") from exc
    if recorder.returncode:
        try:
            payload = json.loads(stdout)
        except ValueError:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        errors = {
            "page": "The staging server could not open this Suno song.",
            "play_controls": "The Suno page loaded, but the staging server could not find the song's Play button.",
            "play_click": "The staging server could not press Play on the Suno song page.",
            "play_start": "Suno did not start playing after the staging server pressed Play.",
            "media_denied": "Suno declined the audio playback request from the staging server.",
            "interrupted": "Playback stalled or ended early. No incomplete recording was saved.",
            "duration": "Cloud recording supports songs up to 8 minutes long.",
            "audio": "Playback finished, but no complete, audible recording was received.",
        }
        code = payload.get("error")
        if not isinstance(code, str) or code not in errors:
            code = "runtime"
        raw_counts = payload.get("diagnostics")
        counts = {}
        if isinstance(raw_counts, dict):
            for key in ("mediaDenied", "mediaFailed", "scriptsBlocked", "scriptsFailed", "pageErrors"):
                if type(raw_counts.get(key)) is int:
                    counts[key] = min(max(raw_counts[key], 0), 999)
        trace = _safe_trace(payload.get("trace"))
        log.warning("Cloud recording failed: stage=%s diagnostics=%s trace=%s",
                    code, counts, json.dumps(trace, separators=(",", ":")))
        raise RuntimeError(errors.get(code, "The staging recording tools could not start."))
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError("No audio file was produced by the cloud recorder.")
