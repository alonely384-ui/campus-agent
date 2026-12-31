"""Explicit optional English Tesseract data install. Sets no system preferences."""
from pathlib import Path
import hashlib
from urllib.request import urlopen
import sys

EXPECTED = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
URL = "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata"

if __name__ == "__main__":
    folder = Path(sys.argv[1] if len(sys.argv)>1 else "local-data/tessdata").resolve()
    folder.mkdir(parents=True,exist_ok=True)
    path=folder/"eng.traineddata"
    if path.exists():
        data=path.read_bytes()
    else:
        with urlopen(URL,timeout=45) as src:
            data=src.read(8*1024*1024)
    if hashlib.sha256(data).hexdigest()!=EXPECTED:
        raise SystemExit("English OCR data checksum mismatch. No files overwritten.")
    if not path.exists():
        with path.open("xb") as out:
            out.write(data)
    print("TESSDATA_PREFIX =",folder)
