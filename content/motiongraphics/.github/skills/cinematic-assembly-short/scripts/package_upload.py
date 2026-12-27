"""Package three verified Shorts deliverables into a new, verified ZIP."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


def checksum(stream):
    digest = sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def package_upload(video: Path, cover: Path, upload: Path, output: Path) -> str:
    if video.suffix.lower() != ".mp4" or cover.suffix.lower() not in {".jpg", ".jpeg"}:
        raise ValueError("Select the verified MP4 and its JPEG cover.")
    if output.suffix.lower() != ".zip":
        raise ValueError("The output filename must end in .zip.")
    members = (
        (video, video.name, ZIP_STORED),
        (cover, cover.name, ZIP_STORED),
        (upload, "YOUTUBE-UPLOAD.md", ZIP_DEFLATED),
    )
    checksums = {}
    for source, name, _ in members:
        if not source.is_file() or not source.stat().st_size:
            raise ValueError(f"Missing or empty deliverable: {source}")
        with source.open("rb") as handle:
            checksums[name] = checksum(handle)
    if not upload.read_text(encoding="utf-8-sig").strip():
        raise ValueError("The upload copy must contain publishing text.")

    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        raise FileExistsError(f"The delivery ZIP already exists: {output}")
    with TemporaryDirectory(prefix="upload-pack-", dir=output.parent) as staging:
        candidate = Path(staging) / output.name
        with ZipFile(candidate, "w") as archive:
            for source, name, compression in members:
                archive.write(source, arcname=name, compress_type=compression)
        with ZipFile(candidate) as archive:
            if archive.namelist() != list(checksums) or archive.testzip() is not None:
                raise ValueError("The staged ZIP failed its integrity check.")
            for name, expected in checksums.items():
                with archive.open(name) as handle:
                    if checksum(handle) != expected:
                        raise ValueError(f"The packaged file differs from its source: {name}")
        with candidate.open("rb") as handle:
            digest = checksum(handle)
        # A same-volume hard link exposes the complete ZIP and fails if a competing output exists.
        os.link(candidate, output)
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--video", required=True, type=Path)
    parser.add_argument("--cover", required=True, type=Path)
    parser.add_argument("--upload", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        digest = package_upload(args.video, args.cover, args.upload, args.output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"{args.output}: SHA-256 {digest}")


if __name__ == "__main__":
    main()
