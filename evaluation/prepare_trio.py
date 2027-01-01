"""Prepare the exact three-paper regression set. Never overwrite a mismatched file."""
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
DIGESTS = {
    "1706.03762v7": "bdfaa68d8984f0dc02beaca527b76f207d99b666d31d1da728ee0728182df697",
    "2106.09685v2": "e9a0d3128767db616085dc0f4e6e455e672e89af823e8ed1282793682787395a",
    "2305.14314v1": "33a4e757c19d6ea8d3cca8958fce8fe405e290272e135c99ee66065c775d5bd1",
}


def prepare():
    folder = ROOT / "local-data" / "papers"
    folder.mkdir(parents=True, exist_ok=True)
    for version, digest in DIGESTS.items():
        target = folder / (version + ".pdf")
        example = ROOT / "examples" / target.name
        if target.exists() or example.exists():
            data = (target if target.exists() else example).read_bytes()
        else:
            with urlopen("https://arxiv.org/pdf/" + version, timeout=45) as response:
                data = response.read(32 * 1024**2)
        if sha256(data).hexdigest() != digest:
            raise SystemExit(f"{version}: PDF checksum mismatch")
        if not target.exists():
            with target.open("xb") as out:
                out.write(data)
        print(version, digest)


if __name__ == "__main__":
    prepare()
