"""Exclusive ownership and logical byte reservations for one Agent's file store."""

import fcntl
import os
import re
import shutil
from pathlib import Path
from uuid import UUID


class TransferStorage:
    def __init__(self, root: Path):
        self.root = root
        self.directory_fd = None
        self.received_bytes = 0

    def acquire(self):
        if self.directory_fd is not None:
            return
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(self.root, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            received = self.root / "received"
            uploads = self.root / "uploads"
            for directory in (received, uploads):
                if directory.is_symlink():
                    raise OSError("unsafe transfer directory")
            if uploads.exists():
                for entry in uploads.iterdir():
                    if re.fullmatch(r"(?:upload-|tmp)[a-z0-9_]{8}", entry.name):
                        if entry.is_dir() and not entry.is_symlink():
                            shutil.rmtree(entry)
            used = 0
            if received.exists():
                for entry in received.iterdir():
                    if re.fullmatch(r"\.[0-9a-f-]{36}\.part", entry.name):
                        try:
                            UUID(entry.name[1:-5])
                        except ValueError:
                            pass
                        else:
                            entry.unlink()
                            continue
                    used += max(1, entry.lstat().st_size)
            self.received_bytes = used
        except BaseException:
            os.close(fd)
            raise
        self.directory_fd = fd

    def close(self):
        if self.directory_fd is not None:
            os.close(self.directory_fd)
            self.directory_fd = None
