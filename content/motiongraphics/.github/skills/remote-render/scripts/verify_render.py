"""Decode a staged Windows render before the remote copy can be deleted."""

import shutil
import subprocess
from pathlib import Path


VIDEO_EXTENSIONS = frozenset({
    ".3gp", ".avi", ".flv", ".m2ts", ".m4v", ".mkv", ".mov", ".mp4",
    ".mpeg", ".mpg", ".mxf", ".ogv", ".webm", ".wmv",
})


def is_video(path: str | Path) -> bool:
    return Path(path).suffix.lower() in VIDEO_EXTENSIONS


def verify_video(path: Path) -> None:
    """Read the entire first video stream and every audio stream, if present."""
    path = path.resolve()
    try:
        if not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError(f"Cannot verify the render: {path} is missing or empty")
    except OSError as exc:
        raise RuntimeError(f"Cannot read the render at {path}: {exc}") from exc

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise RuntimeError("FFmpeg must be available on the Windows PATH to verify a render")
    command = [
        ffmpeg, "-v", "error", "-xerror", "-nostdin", "-protocol_whitelist", "file",
        "-i", str(path), "-map", "0:v:0", "-map", "0:a?", "-abort_on",
        "empty_output_stream", "-f", "null", "-",
    ]
    errors = b""
    try:
        with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as process:
            while chunk := process.stderr.read(4096):
                errors = (errors + chunk)[-4096:]
            returncode = process.wait()
    except OSError as exc:
        raise RuntimeError(f"Could not run FFmpeg to verify {path}: {exc}") from exc
    if returncode:
        detail = errors.decode(errors="replace").strip() or f"exit code {returncode}"
        raise RuntimeError(f"FFmpeg could not decode {path}: {detail}")
