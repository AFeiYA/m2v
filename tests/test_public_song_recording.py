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
