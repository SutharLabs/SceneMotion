#!/usr/bin/env python3
"""Linux job supervisor for the per-node MotionGraphics render queue."""
from __future__ import annotations

import argparse
from collections import defaultdict
from contextlib import contextmanager
import ctypes
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import time


BOOT_ID = Path("/proc/sys/kernel/random/boot_id")
POLL_SECONDS = 0.25


def atomic_text(path: Path, value: str) -> None:
    temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temporary.write_text(value, encoding="utf-8")
    temporary.replace(path)


def process(pid: int) -> tuple[int, int, str] | None:
    """Return parent PID, kernel start time and state for a Linux process."""
    if pid <= 1:
        return None
    try:
        fields = Path(f"/proc/{pid}/stat").read_text(errors="replace").rsplit(")", 1)[1].split()
        return int(fields[1]), int(fields[19]), fields[0]
    except (OSError, IndexError, ValueError):
        return None


def target(pid: int, start: int, signo: int) -> None:
    """Signal a specific queued process identity, even if a PID was recycled."""
    descriptor = None
    try:
        if hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"):
            descriptor = os.pidfd_open(pid)
        current = process(pid)
        if current is None or current[1] != start or current[2] == "Z":
            return
        if descriptor is None:
            os.kill(pid, signo)
        else:
            signal.pidfd_send_signal(descriptor, signo)
    except ProcessLookupError:
        return
    finally:
        if descriptor is not None:
            os.close(descriptor)


def owned_processes(supervisor: int, inherited: frozenset[tuple[int, int]]) -> dict[int, tuple[int, str]]:
    """Find descendants, including browser children that changed process groups."""
    children = defaultdict(list)
    for entry in Path("/proc").iterdir():
        if entry.name.isdecimal():
            pid = int(entry.name)
            stat = process(pid)
            if stat is not None:
                parent, start, state = stat
                children[parent].append((pid, start, state))
    owned = {}
    pending = list(children[supervisor])
    while pending:
        pid, start, state = pending.pop()
        if (pid, start) not in inherited:
            owned[pid] = (start, state)
            pending.extend(children[pid])
    return owned


@contextmanager
def locked(handle):
    fcntl.flock(handle, fcntl.LOCK_EX)
    try:
        yield
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)


def try_lock(handle) -> bool:
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def read_request(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def active_requests(folder: Path, boot: str) -> list[tuple[str, dict]]:
    pending = []
    for path in folder.glob("*.queue"):
        request = read_request(path)
        pid, start = request["supervisor"]
        current = process(pid) if request["boot"] == boot else None
        if current is not None and current[1] == start and current[2] != "Z":
            pending.append((path.stem, request))
            continue
        # A supervisor can be killed externally while a child is suspended.
        # Its saved process identities are valid only within the current boot.
        if request["boot"] == boot:
            for child, child_start in request.get("suspended", []):
                target(child, child_start, signal.SIGKILL)
        atomic_text(path.with_suffix(".state"), "LOST\n")
        if not path.with_suffix(".exit").exists():
            atomic_text(path.with_suffix(".exit"), "125\n")
        path.unlink()
    return sorted(pending, key=lambda entry: (
        entry[1]["priority"] != "short", entry[1]["enqueued"], entry[0],
    ))


class Job:
    def __init__(self, base: Path, priority: str, script: Path):
        self.base = base
        self.priority = priority
        self.script = script
        self.pid = os.getpid()
        # Adopt orphaned render descendants so detached browser helpers stay in
        # the supervised tree after their original parent exits.
        if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
            raise OSError(ctypes.get_errno(), "Cannot supervise render descendants")
        self.inherited = frozenset((pid, data[0]) for pid, data in owned_processes(self.pid, frozenset()).items())
        self.boot = BOOT_ID.read_text(encoding="ascii").strip()
        self.child: subprocess.Popen | None = None
        self.request = {
            "boot": self.boot,
            "enqueued": time.monotonic_ns(),
            "priority": priority,
            "supervisor": [self.pid, process(self.pid)[1]],
        }
        self.started: float | None = None
        self.cancelled = False

    def path(self, extension: str) -> Path:
        return self.base.with_name(f"{self.base.name}.{extension}")

    def state(self, name: str) -> None:
        atomic_text(self.path("state"), f"{name}\n")

    def publish(self) -> None:
        atomic_text(self.path("queue"), json.dumps(self.request))

    def request_cancel(self, _signo, _frame) -> None:
        self.cancelled = True

    def suspend(self) -> bool:
        sent: set[tuple[int, int]] = set()
        for _ in range(20):
            snapshot = owned_processes(self.pid, self.inherited)
            if not snapshot or self.child.poll() is not None:
                return False
            self.request["suspended"] = [(pid, start) for pid, (start, _) in snapshot.items()]
            self.publish()
            if all(state in {"T", "t", "Z"} or (state == "D" and (pid, start) in sent)
                   for pid, (start, state) in snapshot.items()):
                return True
            for pid, (start, state) in snapshot.items():
                if state not in {"T", "t", "Z"}:
                    target(pid, start, signal.SIGSTOP)
                    sent.add((pid, start))
            time.sleep(0.025)
        return False

    def resume(self) -> None:
        for pid, start in self.request.pop("suspended", []):
            target(pid, start, signal.SIGCONT)
        self.publish()

    def perform(self, heavy) -> int:
        self.state("QUEUED")
        self.publish()
        atomic_text(self.path("pid"), f"{self.pid}\n")
        paused = False
        while not self.cancelled:
            if self.child is not None and (code := self.child.poll()) is not None:
                return code if code >= 0 else 128 - code
            with (self.base.parent / "scheduler.lock").open("a") as gate, locked(gate):
                queue = active_requests(self.base.parent, self.boot)
                first, next_request = queue[0]
                if self.child is None or paused:
                    if first == self.base.name and try_lock(heavy):
                        if paused:
                            self.resume()
                            print("[remote] resumed long render", flush=True)
                            paused = False
                        else:
                            self.child = subprocess.Popen(
                                ["bash", str(self.script)], stdin=subprocess.DEVNULL,
                                start_new_session=True, pass_fds=(heavy.fileno(),),
                            )
                            self.started = time.monotonic()
                        self.state("RUNNING")
                elif self.priority == "long" and next_request["priority"] == "short":
                    if self.suspend():
                        self.state("PAUSED")
                        print(f"[remote] paused long render for Short {first}", flush=True)
                        fcntl.flock(heavy, fcntl.LOCK_UN)
                        paused = True
                    else:
                        # An uninterruptible stop may take longer than this
                        # pass. Keep the node slot and let the renderer retry.
                        self.resume()
            time.sleep(POLL_SECONDS)
        return 143

    def clean_up(self) -> None:
        snapshot = owned_processes(self.pid, self.inherited)
        for pid, (start, _) in snapshot.items():
            target(pid, start, signal.SIGTERM)
            target(pid, start, signal.SIGCONT)
        if self.child is not None:
            try:
                self.child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass
        for pid, (start, _) in owned_processes(self.pid, self.inherited).items():
            target(pid, start, signal.SIGKILL)

    def run(self) -> int:
        for signo in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signo, self.request_cancel)
        code = 125
        # An older worker may still own heavy.lock. Its work is allowed to
        # finish without sending signals to a process this queue never started.
        with (self.base.parent / "heavy.lock").open("a") as heavy:
            try:
                code = self.perform(heavy)
            finally:
                self.clean_up()
                with (self.base.parent / "scheduler.lock").open("a") as gate, locked(gate):
                    self.path("queue").unlink(missing_ok=True)
                    self.state("FINISHED")
                    atomic_text(self.path("exit"), f"{code}\n")
                    elapsed = int(time.monotonic() - self.started) if self.started is not None else 0
                    print(f"[remote] end rc={code} elapsed={elapsed}s", flush=True)
        return code


def cancel(base: Path) -> None:
    try:
        request = read_request(base.with_name(f"{base.name}.queue"))
    except FileNotFoundError:
        if base.with_name(f"{base.name}.exit").exists():
            return
        # A job preparing its proxy is still the original detached launcher.
        # Match its unique script path before sending a signal to the receipt PID.
        pid = int(base.with_name(f"{base.name}.pid").read_text())
        current = process(pid)
        if current is not None:
            arguments = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
            if os.fsencode(f"{base}.launch.sh") in arguments or os.fsencode(base) in arguments:
                target(pid, current[1], signal.SIGTERM)
                return
        raise RuntimeError("render job is no longer active")
    if request["boot"] == BOOT_ID.read_text(encoding="ascii").strip():
        target(*request["supervisor"], signal.SIGTERM)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("run", "cancel"))
    parser.add_argument("base", type=Path)
    parser.add_argument("priority", nargs="?", choices=("short", "long"))
    parser.add_argument("script", type=Path, nargs="?")
    args = parser.parse_args()
    if args.action == "cancel":
        cancel(args.base)
        return 0
    if args.priority is None or args.script is None:
        parser.error("run needs a priority and payload script")
    return Job(args.base, args.priority, args.script).run()


if __name__ == "__main__":
    raise SystemExit(main())
