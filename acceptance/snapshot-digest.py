#!/usr/bin/env python3
"""Print a deterministic content fingerprint for an isolated source snapshot."""
import hashlib
import os
from pathlib import Path
import sys


def snapshot_digest(root):
    root = Path(root).resolve(strict=True)
    entries = []
    for directory, names, files in os.walk(root, followlinks=False):
        names.sort()
        for name in names:
            path = Path(directory) / name
            if path.is_symlink(): raise ValueError(f'Symlink in source snapshot: {path.relative_to(root)}')
        names[:] = [name for name in names if name not in ('.git', 'node_modules')]
        for name in sorted(files):
            path = Path(directory) / name
            if path.is_symlink() or not path.is_file():
                raise ValueError(f'Non-regular file in source snapshot: {path.relative_to(root)}')
            entries.append(path)
    digest = hashlib.sha256()
    for path in sorted(entries, key=lambda value: value.relative_to(root).as_posix()):
        content = hashlib.sha256(path.read_bytes()).hexdigest()
        digest.update(path.relative_to(root).as_posix().encode('utf-8') + b'\0' + content.encode('ascii') + b'\n')
    return digest.hexdigest()


if __name__ == '__main__':
    if len(sys.argv) != 2: raise SystemExit('usage: snapshot-digest.py /absolute/snapshot/path')
    if not Path(sys.argv[1]).is_absolute(): raise SystemExit('snapshot path must be absolute')
    print(snapshot_digest(sys.argv[1]))
