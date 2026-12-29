"""Incremental, local photo search index. Only web copies are read."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from PIL import Image, ImageOps

PUBLIC = Path(__file__).resolve().parents[1] / "public"
INDEX = PUBLIC / "check/index.json"


def records(catalog):
    for status in ("catalog", "spoilers", "wishes"):
        source = catalog if status == "catalog" else json.loads((PUBLIC / f"{status}.json").read_text("utf-8"))
        seen = set()
        for item in source["items"]:
            if not all(item.get(key) for key in ("id", "image", "country", "flavor", "type")):
                raise ValueError(f"Incomplete {status} entry")
            if not re.fullmatch(r"images/[a-zA-Z0-9_./-]+\.(?:webp|jpe?g|png)(?:\?v=[a-f0-9]+)?", item["image"], re.I):
                raise ValueError(f"Invalid {status} image path")
            if item["id"] in seen:
                raise ValueError(f"Duplicate {status} ID: {item['id']}")
            seen.add(item["id"])
            yield status, item


def prepare_image(path, crop):
    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
    if image.getextrema()[3][0] < 255:
        image = Image.alpha_composite(Image.new("RGBA", image.size, "white"), image)
    image.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
    width, height = image.size
    left, top, w, h = crop[:4]
    if min(left, top) < 0 or min(w, h) <= 0 or left + w > 1.001 or top + h > 1.001:
        raise ValueError(f"Invalid crop: {path.name}")
    rect = [round(left * width), round(top * height), round(w * width), round(h * height)]
    x, y, w, h = rect
    preview = image.crop((x, y, min(width, x + w), min(height, y + h)))
    preview.thumbnail((156, 196), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    preview.save(buf, "WEBP", quality=78)
    pixels = dict(width=width, height=height, rect=rect, data=base64.b64encode(image.tobytes()).decode())
    return pixels, base64.b64encode(buf.getvalue()).decode()


def build_index(catalog):
    previous = json.loads(INDEX.read_text("utf-8")) if INDEX.exists() else {}
    old = {(row["status"], row["id"]): row for row in previous.get("items", [])}
    node = os.environ.get("NODE_BINARY") or shutil.which("node")
    if not node:
        raise RuntimeError("Node.js 20+ required. Set NODE_BINARY to the Node executable.")
    script = Path(__file__).with_name("embed.mjs")
    rows = []
    updated = 0
    with subprocess.Popen([node, str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as worker:
        try:
            settings = json.loads(worker.stdout.readline())
            for status, item in records(catalog):
                path = (PUBLIC / item["image"].split("?")[0]).resolve()
                if not path.is_relative_to((PUBLIC / "images").resolve()):
                    raise ValueError("Photo must be inside public/images")
                crop = settings["crops"].get(item["id"]) if status == "catalog" else item.get("crop")
                crop = crop or [0, 0, 1, 1]
                digest = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
                row = dict(status=status, id=item["id"], hash=digest, crop=crop[:4])
                if status != "catalog":
                    row.update({key: item[key] for key in ("type", "country", "flavor")})
                cached = old.get((status, item["id"]), {})
                if (previous.get("version") == settings["version"] and cached.get("hash") == digest
                        and cached.get("crop") == row["crop"] and cached.get("vectors") and cached.get("preview")):
                    row.update(vectors=cached["vectors"], preview=cached["preview"])
                else:
                    pixels, row["preview"] = prepare_image(path, crop)
                    worker.stdin.write(json.dumps(pixels) + "\n")
                    worker.stdin.flush()
                    row["vectors"] = json.loads(worker.stdout.readline())
                    updated += 1
                    if updated % 25 == 0:
                        print(f"Indexed {updated} new photos", flush=True)
                rows.append(row)
        finally:
            worker.stdin.close()
        if worker.wait():
            raise RuntimeError("Photo indexing failed")
    index = dict(version=settings["version"], items=rows)
    if index != previous:
        with tempfile.NamedTemporaryFile("w", dir=INDEX.parent, encoding="utf-8", delete=False) as tmp:
            json.dump(index, tmp, ensure_ascii=False, separators=(",", ":"))
        Path(tmp.name).chmod(0o644)
        Path(tmp.name).replace(INDEX)
    print(f"Photo index: {len(rows)} entries, {updated} recomputed")


if __name__ == "__main__":
    build_index(json.loads((PUBLIC / "catalog.json").read_text("utf-8")))
