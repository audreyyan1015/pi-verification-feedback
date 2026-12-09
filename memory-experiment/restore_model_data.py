"""Restore the exact release's generated catalog without querying live providers."""
from pathlib import Path
import sys
import tarfile


def restore(repo: Path, archive: Path) -> int:
    prefix = "package/dist/providers/data/"
    destination = repo / "packages/ai/src/providers/data"
    destination.mkdir(parents=True, exist_ok=True)
    count = 0
    with tarfile.open(archive, "r:gz") as bundle:
        for member in bundle.getmembers():
            if not member.isfile() or not member.name.startswith(prefix):
                continue
            name = member.name[len(prefix):]
            if "/" in name or name in {"", ".", ".."} or not name.endswith(".json"):
                raise ValueError(f"Unexpected model-data path: {member.name}")
            source = bundle.extractfile(member)
            if source is None:
                raise ValueError(f"Missing member: {member.name}")
            (destination / name).write_bytes(source.read())
            count += 1
    if count == 0 or not (destination / ".manifest.json").exists():
        raise ValueError("Release archive has no complete model-data manifest")
    return count


if __name__ == "__main__":
    print(f"Restored {restore(Path(sys.argv[1]), Path(sys.argv[2]))} release catalog files.")
