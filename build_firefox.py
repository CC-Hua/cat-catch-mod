#!/usr/bin/env python3
"""Build the Firefox AMO package for cat-catch-mod from source."""
import json, os, zipfile
ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "cat-catch-mod-firefox.zip")
EXCLUDE = {".git", ".gitignore", "README.md", "LICENSE", "build_firefox.py",
           "manifest.firefox.json", "manifest.firefox-amo.json", "updates.xml", "updates.json",
           "cat-catch-mod-firefox.zip"}
manifest_bytes = (json.dumps(json.load(open(os.path.join(ROOT, "manifest.firefox-amo.json"), encoding="utf-8")),
                              ensure_ascii=False, indent=3) + "\n").encode("utf-8")
with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDE)
        for name in sorted(filenames):
            if name in EXCLUDE:
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
            data = manifest_bytes if rel == "manifest.json" else open(full, "rb").read()
            z.writestr(rel, data)
print("Built", OUT)
