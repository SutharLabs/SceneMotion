"""Read the shared approved-release record for an assembly Short."""

from fractions import Fraction
import hashlib
import json
from pathlib import Path


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def project_path(project, value):
    if not isinstance(value, (str, Path)) or not str(value).strip():
        raise ValueError("Expected a project-relative release path.")
    path = Path(value)
    if path.drive or path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Expected a project-relative release path: {value}")
    resolved = (project / path).resolve()
    if resolved == project or not resolved.is_relative_to(project):
        raise ValueError(f"Release path is outside the project: {value}")
    return resolved


def file_digest(value, label):
    if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise ValueError(f"Expected lowercase SHA-256 for {label}.")
    return value


def checked_asset(project, entry):
    path = project_path(project, entry["path"])
    if sha256(path) != file_digest(entry["sha256"], path.name):
        raise ValueError(f"Release fingerprint mismatch: {path.name}")
    return path


def read_record(project, path):
    project = project.resolve()
    record_path = project_path(project, path)
    record = json.loads(record_path.read_text(encoding="utf-8-sig"))
    if not isinstance(record, dict) or type(record.get("schemaVersion")) is not int or record["schemaVersion"] != 1:
        raise ValueError("Expected a version 1 assembly release record.")
    revision = record.get("revision")
    if not isinstance(revision, str) or not revision or any(
        char not in "abcdefghijklmnopqrstuvwxyz0123456789-" for char in revision
    ):
        raise ValueError("Use a lowercase release revision ID such as compact.")
    approved = record["approvedPreview"]
    preview = project_path(project, approved["path"])
    preview_sha = file_digest(approved["sha256"], preview.name)
    clock_path = checked_asset(project, record["timing"])
    clock = json.loads(clock_path.read_text(encoding="utf-8-sig"))
    native = record["native"]
    width, height = native["width"], native["height"]
    fps, frames, sample_rate = (clock[key] for key in ("frameRate", "frames", "sampleRate"))
    if any(type(value) is not int or value <= 0 for value in (width, height, fps, frames, sample_rate)):
        raise ValueError("Expected positive integer dimensions, cadence and sample rate.")
    if width * 16 != height * 9:
        raise ValueError("Expected native portrait dimensions in a 9:16 ratio.")
    video = project_path(project, native["video"])
    verification = project_path(project, native["verification"])
    prior_verification = native.get("verificationSha256")
    if prior_verification is not None:
        file_digest(prior_verification, verification.name)
    if video.parent != project / "out" or video.suffix.lower() != ".mp4":
        raise ValueError("The native MP4 must have a direct destination in out/.")
    return {
        "revision": revision,
        "project": project,
        "preview": preview,
        "preview_sha256": preview_sha,
        "timing_sha256": record["timing"]["sha256"],
        "video": video,
        "verification": verification,
        "prior_verification_sha256": prior_verification,
        "width": width,
        "height": height,
        "fps": fps,
        "frames": frames,
        "sample_rate": sample_rate,
        "upload": record.get("upload"),
    }


def verify_preview(release):
    preview = release["preview"]
    if sha256(preview) != release["preview_sha256"]:
        raise ValueError(f"Approved preview fingerprint mismatch: {preview.name}")


def delivery_inputs(release):
    upload = release["upload"]
    if not isinstance(upload, dict):
        raise ValueError("Add verified upload artwork and guide before packaging this release.")
    receipt = json.loads(release["verification"].read_text(encoding="utf-8-sig"))
    audio = receipt.get("audio", {})
    expected = {key: release[key] for key in ("width", "height", "frames")}
    expected["frameRate"] = release["fps"]
    duration = Fraction(release["frames"], release["fps"])
    if (receipt.get("fullDecode") is not True
            or Path(receipt["output"]).name != release["video"].name
            or any(receipt.get(key) != value for key, value in expected.items())
            or abs(Fraction(receipt["durationSeconds"]) - duration) > Fraction(1, 1_000_000)
            or audio.get("matchesSource") is not True
            or audio.get("sourceSha256") != release["preview_sha256"]
            or audio.get("sampleRate") != release["sample_rate"]):
        raise ValueError("The native verification does not match this approved release.")
    if receipt.get("release") != {
        "revision": release["revision"], "timingSha256": release["timing_sha256"]
    }:
        prior = release["prior_verification_sha256"]
        if "release" in receipt or prior is None or sha256(release["verification"]) != prior:
            raise ValueError("The native verification does not attest to this timing revision.")

    frame = upload["thumbnail"]["frame"]
    if type(frame) is not int or not 0 <= frame < release["frames"]:
        raise ValueError("The cover frame or in-video fallback must be within this cut.")
    extras = upload.get("extras", [])
    if not isinstance(extras, list):
        raise ValueError("Expected a list of fingerprinted upload extras.")
    selected = [release["video"]]
    expected_hashes = {release["video"]: file_digest(receipt["sha256"], release["video"].name)}
    for item in (upload["thumbnail"], upload["guide"], *extras):
        path = project_path(release["project"], item["path"])
        selected.append(path)
        expected_hashes[path] = file_digest(item["sha256"], path.name)
    return selected, expected_hashes
