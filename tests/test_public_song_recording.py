from unittest.mock import MagicMock

import pytest

from src import public_song_recording as recording


SONG = "https://suno.com/song/45ee69c4-412d-420c-9777-2fdbf6322597"


@pytest.mark.parametrize("url", [
    "http://suno.com/s/public-share",
    "https://suno.com.evil.example/s/public-share",
    "https://suno.com@localhost/s/public-share",
    "https://suno.com:443/s/public-share",
    "https://suno.com/s/public-share%2fexample",
    "https://suno.com/create",
])
def test_invalid_recording_page_rejected_before_network(url):
    with pytest.raises(ValueError, match="public Suno"):
        recording.public_page_url(url)


def test_share_redirect_validates_every_destination(monkeypatch):
    session = MagicMock()
    session.__enter__.return_value = session
    response = session.get.return_value.__enter__.return_value
    response.is_redirect = True
    response.headers = {"Location": "https://127.0.0.1/private"}
    monkeypatch.setattr(recording.requests, "Session", lambda: session)
    with pytest.raises(ValueError, match="public Suno"):
        recording.fetch_public_song("https://suno.com/s/share-id")
    session.get.assert_called_once_with("https://suno.com/s/share-id", allow_redirects=False, stream=True, timeout=(5, 10))


def test_public_metadata_does_not_require_media_url(monkeypatch):
    session = MagicMock()
    session.__enter__.return_value = session
    response = session.get.return_value.__enter__.return_value
    response.is_redirect = False
    response.status_code = 200
    response.iter_content.return_value = [b'<meta property="og:title" content="My Song &amp; Friends">']
    monkeypatch.setattr(recording.requests, "Session", lambda: session)
    song = recording.fetch_public_song(f"{SONG}?sh=share-id")
    assert song.title == "My Song & Friends"
    assert song.id == SONG.rsplit("/", 1)[-1]
    assert song.audio_url == song.video_url == ""
    session.get.assert_called_once_with(SONG, allow_redirects=False, stream=True, timeout=(5, 10))


def test_link_only_song_accepts_anonymous_share_redirect(monkeypatch):
    session = MagicMock()
    session.__enter__.return_value = session
    redirect = MagicMock(is_redirect=True, headers={"Location": f"{SONG}?sh=share-id"})
    page = MagicMock(is_redirect=False, status_code=200)
    page.iter_content.return_value = [b"<html></html>"]
    session.get.return_value.__enter__.side_effect = [redirect, page]
    monkeypatch.setattr(recording.requests, "Session", lambda: session)
    monkeypatch.setattr(recording, "_extract_clip_from_rsc", lambda _: {
        "id": SONG.rsplit("/", 1)[-1], "title": "Link Only Song", "is_public": False,
        "metadata": {"prompt": "A verse for alignment"},
    })
    song = recording.fetch_public_song("https://suno.com/s/share-id")
    assert song.title == "Link Only Song"
    assert song.is_public is False
    assert song.lyrics == "A verse for alignment"
    assert session.trust_env is False


@pytest.mark.parametrize("status", [401, 403, 404])
def test_song_unavailable_anonymously_still_rejected(monkeypatch, status):
    session = MagicMock()
    session.__enter__.return_value = session
    response = session.get.return_value.__enter__.return_value
    response.is_redirect = False
    response.status_code = status
    monkeypatch.setattr(recording.requests, "Session", lambda: session)
    with pytest.raises(ValueError, match="opens without signing in"):
        recording.fetch_public_song(SONG)


def test_recording_failure_trace_only_logs_allowed_fields():
    safe = recording._safe_trace({
        "network": [
            {"host": "cdn1.suno.ai", "phase": "play", "type": "media", "kind": "media",
             "status": 403, "songMatch": True, "count": 1, "url": SONG, "error": SONG},
            {"host": "suno.ai.other-domain.com", "status": 403},
        ],
        "player": [{"source": "blob", "paused": True, "attempted": True, "mediaError": 4,
                    "durationMs": None, "positionMs": 0, "src": SONG}],
        "blocked": [
            {"phase": "load", "host": "hcaptcha", "type": "script", "count": 1},
            {"phase": "play", "host": "unlisted.example.com", "type": "fetch"},
        ],
        "mse": {"aac": False, "mp3": True, "opus": SONG},
        "browserVersion": "154.0.100.2",
        "omitted": 3,
    })
    assert safe == {
        "network": [{"host": "cdn1.suno.ai", "phase": "play", "type": "media", "kind": "media",
                     "status": 403, "songMatch": True, "count": 1}],
        "player": [{"source": "blob", "paused": True, "attempted": True, "mediaError": 4, "positionMs": 0}],
        "blocked": [{"host": "hcaptcha", "phase": "load", "type": "script", "count": 1}],
        "mse": {"aac": False, "mp3": True},
        "browserVersion": "154.0.100.2",
        "omitted": 3,
    }
