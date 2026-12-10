"""Transfer finalized Jibri audio to the local directory service."""

import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.parse import urlsplit


ROOT = Path("/storage/recordings")
ROOM = re.compile(r"call-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})")
SESSION = re.compile(r"[A-Za-z0-9_-]{1,128}")
SECRET = os.environ["CALLS_IMPORT_SECRET"]
LIMIT = 200 * 1024 * 1024


def room_id(metadata):
    # This pinned Jibri build emits meeting_url, with conference_details used for
    # the conference session ID. Treat it as data: it is never fetched.
    value = metadata.get("meeting_url") if isinstance(metadata, dict) else None
    if isinstance(value, str):
        parsed = urlsplit(value)
        if (parsed.scheme, parsed.netloc) == ("http", "jitsi-web:8000") and not parsed.query and not parsed.fragment:
            match = ROOM.fullmatch(parsed.path.removeprefix("/"))
            if match:
                return match[1]
    raise ValueError("room metadata invalid")


def import_recording(folder):
    if not SESSION.fullmatch(folder.name):
        raise ValueError("invalid recording directory")
    meta = folder / "metadata.json"
    if meta.is_symlink() or not meta.is_file() or meta.stat().st_size > 64 * 1024:
        raise ValueError("invalid recording metadata")
    call_id = room_id(json.loads(meta.read_bytes()))
    videos = [p for p in folder.glob("*.mp4") if p.is_file() and not p.is_symlink()]
    if len(videos) != 1:
        raise ValueError("expected one finalized video")
    key = hashlib.sha256(f"{call_id}/{folder.name}".encode()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="recording-") as tmp:
        audio = Path(tmp) / "recording.m4a"
        subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-i", str(videos[0]),
             "-map", "0:a:0", "-vn", "-c:a", "copy", "-fs", str(LIMIT + 1024 * 1024), str(audio)],
            check=True, timeout=180, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        size = audio.stat().st_size
        if not 0 < size < LIMIT:
            raise ValueError("invalid or oversized audio")
        connection = http.client.HTTPConnection("backend", 8080, timeout=120)
        try:
            with audio.open("rb") as source:
                connection.request(
                    "POST", f"/internal/jitsi/recordings/{call_id}/{key}", source,
                    {"Authorization": f"Bearer {SECRET}", "Content-Length": str(size),
                     "Content-Type": "audio/mp4"},
                )
                response = connection.getresponse()
                response.read(4096)
                if response.status not in (200, 201, 410):
                    raise ValueError(f"import replied {response.status}")
                print(f"recording {key[:12]} confirmed: HTTP {response.status}")
        finally:
            connection.close()
    (folder / ".corp-imported").touch()
    # Keep metadata and the durable marker. Retain the original only until archive acceptance.
    videos[0].unlink()


def main():
    delays = {}
    while True:
        for folder in ROOT.glob("*"):
            marker = folder / ".corp-finalized"
            if (not folder.is_dir() or folder.is_symlink() or not marker.is_file()
                    or marker.is_symlink() or (folder / ".corp-imported").exists()):
                continue
            previous, deadline = delays.get(folder.name, (0, 0))
            if time.monotonic() < deadline:
                continue
            try:
                import_recording(folder)
                delays.pop(folder.name, None)
            except (OSError, ValueError, subprocess.SubprocessError, http.client.HTTPException) as exc:
                delay = min(300, 10 * (2 ** min(previous, 5)))
                delays[folder.name] = (previous + 1, time.monotonic() + delay)
                print(f"recording import pending: {type(exc).__name__}; retry in {delay}s")
        time.sleep(3)


if __name__ == "__main__":
    main()
