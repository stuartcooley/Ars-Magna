#!/usr/bin/env python3
"""
build_model.py -- builds model.json.gz, the small language model used by arsmagna3.py.

You only run this once (a ready-made model.json.gz is normally shipped with the program).

It learns two things from free public corpora:
  1. GRAMMAR: which word types (noun, verb, adjective ...) follow which, and what type
     each word usually is -- from the Brown Corpus, where every word is hand-tagged.
  2. PHRASING: which actual word pairs occur together, and how often -- from Brown,
     Project Gutenberg books, and NLTK's web-text samples (about 4 million words).

Corpora are downloaded from NLTK's public GitHub data repository on first run.
Check each corpus's license before redistributing the derived model.

    python3 build_model.py
"""
import gzip
import json
import os
import re
import shutil
import urllib.request
import zipfile
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "corpora_cache")
BASE = "https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/"
CORPORA = ["brown", "gutenberg", "webtext"]
SHORT_OK = set("a i am an as at be by do go he if in is it me my no of oh on or so to up us we".split())


def fetch_corpus(name):
    folder = os.path.join(CACHE, name)
    if not os.path.isdir(folder):
        os.makedirs(CACHE, exist_ok=True)
        zpath = os.path.join(CACHE, name + ".zip")
        if not os.path.exists(zpath):
            print(f"downloading {name} ...")
            urllib.request.urlretrieve(BASE + name + ".zip", zpath)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(CACHE)
    return folder


def coarse(tag):
    """Collapse Brown's ~85 tags into 12 broad word types. None = ignore, '.' = sentence end."""
    raw = tag.lower().replace("*", "")
    if raw == ".":
        return "."
    if not raw or not raw[0].isalpha():
        return None
    if raw.endswith("$"):
        return "DET"                      # possessives: my, John's
    t = raw.split("-")[0]
    if t.startswith(("be", "hv", "do")):
        return "V"
    if t == "md":
        return "AUX"
    if t.startswith("vb"):
        return "V"
    if t.startswith(("nn", "np", "nr")):
        return "N"
    if t.startswith(("jj", "od")) or t == "ap":
        return "ADJ"
    if t == "cd":
        return "NUM"
    if t.startswith(("rb", "rn", "rp", "ql", "wrb")):
        return "ADV"
    if t.startswith(("at", "dt", "abn", "abx", "wdt")):
        return "DET"
    if t == "in":
        return "PREP"
    if t == "to":
        return "TO"
    if t in ("cc", "cs"):
        return "CONJ"
    if t.startswith(("pp", "pn", "wp", "ex")):
        return "PRON"
    return "X"


def main():
    common = {w.strip().lower() for w in open(os.path.join(HERE, "common.txt"), encoding="utf-8")
              if w.strip().isalpha()}
    vocab = {w for w in common if len(w) > 2} | SHORT_OK

    uni, bi = Counter(), Counter()
    wt = {}                     # word -> Counter(tag)
    tt, t1 = Counter(), Counter()

    def feed(tokens):
        """tokens: list of word-or-None; None breaks the chain."""
        prev = None
        for w in tokens:
            if w is not None and w in vocab:
                uni[w] += 1
                if prev is not None:
                    bi[(prev, w)] += 1
                prev = w
            else:
                prev = None

    # --- Brown: words + tags
    folder = fetch_corpus("brown")
    for fn in sorted(os.listdir(folder)):
        if not re.fullmatch(r"c[a-z]\d\d", fn):
            continue
        with open(os.path.join(folder, fn), encoding="latin-1") as f:
            toks, prev_tag = [], "START"
            for item in f.read().split():
                if "/" not in item:
                    continue
                word, tag = item.rsplit("/", 1)
                c = coarse(tag)
                if c == ".":
                    tt[(prev_tag, "END")] += 1
                    t1[prev_tag] += 1
                    prev_tag = "START"
                    toks.append(None)
                    continue
                if c is None:
                    continue
                w = word.lower()
                if not w.isalpha():
                    toks.append(None)
                    continue
                wt.setdefault(w, Counter())[c] += 1
                tt[(prev_tag, c)] += 1
                t1[prev_tag] += 1
                prev_tag = c
                toks.append(w)
            feed(toks)

    # --- Plain text corpora: phrasing only
    for name in ("gutenberg", "webtext"):
        folder = fetch_corpus(name)
        for fn in sorted(os.listdir(folder)):
            if not fn.endswith(".txt"):
                continue
            with open(os.path.join(folder, fn), encoding="latin-1") as f:
                text = f.read().lower()
            for sent in re.split(r"[.!?;:]+|\n\s*\n", text):
                feed([t if (t.isalpha() and (len(t) > 1 or t in SHORT_OK)) else None
                      for t in re.findall(r"[a-z']+", sent)])

    model = {
        "uni": dict(uni),
        "bi": {f"{a} {b}": n for (a, b), n in bi.items() if n >= 2},
        "wt": {w: dict(c) for w, c in wt.items()},
        "tt": {f"{a} {b}": n for (a, b), n in tt.items()},
        "t1": dict(t1),
    }
    out = os.path.join(HERE, "model.json.gz")
    with gzip.open(out, "wt", encoding="utf-8") as f:
        json.dump(model, f)
    print(f"words seen: {sum(uni.values()):,} | pairs kept: {len(model['bi']):,} | "
          f"tagged words: {len(wt):,} | wrote {out} ({os.path.getsize(out)/1e6:.1f} MB)")
    shutil.rmtree(CACHE, ignore_errors=True)   # the downloaded corpora are no longer needed


if __name__ == "__main__":
    main()
