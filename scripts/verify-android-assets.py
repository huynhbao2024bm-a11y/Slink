"""Compare the web assets inside an APK with assets regenerated from the release checkout."""
import hashlib
import pathlib
import sys
import zipfile


def verify(apk, directory):
    root = pathlib.Path(directory)
    expected = {p.relative_to(root).as_posix(): p for p in root.rglob('*') if p.is_file()}
    if not expected or 'index.html' not in expected or 'client/core.js' not in expected:
        raise ValueError('Expected Android web assets are missing')
    prefix = 'assets/web/'
    with zipfile.ZipFile(apk) as archive:
        names = [i.filename[len(prefix):] for i in archive.infolist()
                 if i.filename.startswith(prefix) and not i.is_dir()]
        if len(names) != len(set(names)) or set(names) != set(expected):
            raise ValueError('APK asset list differs from release checkout')
        for name, source in expected.items():
            if hashlib.sha256(archive.read(prefix + name)).digest() != hashlib.sha256(source.read_bytes()).digest():
                raise ValueError('APK contains stale or changed asset: ' + name)
    return len(expected)


if __name__ == '__main__':
    try:
        print('Verified APK web assets:', verify(sys.argv[1], sys.argv[2]))
    except (ValueError, OSError, zipfile.BadZipFile, IndexError) as error:
        sys.exit(str(error))
