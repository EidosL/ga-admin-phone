#!/usr/bin/env python3
"""List every relative link and input path that does not resolve. Exit 1 if there are any.

Copy to _tools/ in a workspace and run from anywhere:
    python -I _tools/links.py [ROOT] [--skip FOLDER ...] [--graph FILE] [--allow-dangling-wikilinks]
ROOT defaults to the folder that holds _tools/. Standard library only.

Checks every .md file outside dot-folders, node_modules/, _archive/, _templates/, raw/ and any
folder named with --skip:
  - markdown links [text](path), [[wikilinks]] / ![[embeds]], .md paths and [[wikilinks]] in
    consumes: / produces: frontmatter, and import lines such as @AGENTS.md (the one-line
    pointers CLAUDE.md and GEMINI.md hold). Web links, #anchors and {placeholders} are skipped.
    Pass --allow-dangling-wikilinks to treat unresolved [[wikilinks]] as warnings instead of errors
    (useful when [[concept]] is also used as unbacked emphasis).
  - backticked paths in list items under an Inputs heading, relative to the file or to ROOT.
    A reference (every-run) input must exist; any other input passes if its folder exists,
    since this run's output may not be made yet.
Fenced code blocks are skipped.

--graph FILE also writes the graph it walked, one JSON object per line: first the root (relative
to FILE), then each file (path, type, title, description, tags) and each link between .md files.
viz.py draws it.
"""
import json
import os
import re
import sys
import urllib.parse
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SKIP = {"node_modules", "_archive", "_templates", "raw"}
LINK = re.compile(r"\[[^\]]*\]\((<[^>]+>|[^)\s]+)\)")
WIKILINK = re.compile(r"!?\[\[([^\[\]\n]+)\]\]")
INLINE_CODE = re.compile(r"`[^`\n]*`")
TICK = re.compile(r"`([^`\s]+)`")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
LINK_KEYS = re.compile(r"^(?:consumes|produces):\s*(.+)$", re.M)
IMPORT = re.compile(r"^@(\S+\.md)\s*$")


def front_matter(text):
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            return text[3:end], text[end + 4:]
    return "", text


def field(front, name):
    m = re.search(rf"^{name}:\s*(.+)$", front, re.M)
    if not m:
        return ""
    v = m.group(1).strip()
    if v[:1] not in "\"'":
        v = re.split(r"\s+#", v, maxsplit=1)[0]  # drop a YAML comment
    if len(v) > 1 and v[0] == v[-1] == '"':
        try:
            return json.loads(v)  # YAML double quotes allow \u escapes
        except ValueError:
            return v[1:-1]
    return v[1:-1] if len(v) > 1 and v[0] == v[-1] == "'" else v


def lines_outside_fences(body):
    fence = None
    for line in body.splitlines():
        s = line.lstrip()
        if s.startswith("```") or s.startswith("~~~"):
            mark = s[:3]
            fence = None if fence == mark else (fence or mark)
            continue
        if fence is None:
            yield line


def looks_like_path(s):
    if any(c in s for c in "{}<>*?|") or re.match(r"^[a-z]+:", s):
        return False
    return "/" in s or bool(re.search(r"\.\w{1,5}$", s))


def main():
    args, skip, graph_out = sys.argv[1:], set(SKIP), None
    allow_dangling_wiki = False
    while "--skip" in args:
        i = args.index("--skip")
        skip.add(args[i + 1])
        del args[i:i + 2]
    if "--graph" in args:
        i = args.index("--graph")
        graph_out = Path(args[i + 1]).resolve()
        del args[i:i + 2]
    if "--allow-dangling-wikilinks" in args:
        args.remove("--allow-dangling-wikilinks")
        allow_dangling_wiki = True
    root = Path(args[0]).resolve() if args else Path(__file__).resolve().parent.parent

    files = sorted(f for f in root.rglob("*.md")
                   if not any(p.startswith(".") or p in skip for p in f.relative_to(root).parts[:-1]))
    by_stem = {}
    by_rel_no_ext = {}
    for f in files:
        rel_posix = f.relative_to(root).as_posix()
        by_rel_no_ext[rel_posix[:-3].lower()] = f
        by_stem.setdefault(f.stem.lower(), []).append(f)

    broken, warnings, nodes, edges, checked = [], [], [], [], 0

    def record_edge(rel, path, src):
        if path.suffix.lower() == ".md" and path.resolve() != src.resolve():
            try:
                edges.append((rel, Path(os.path.relpath(path, root)).as_posix()))
            except ValueError:  # another drive
                pass

    def link(f, rel, target):
        nonlocal checked
        if re.match(r"^[a-z]+:", target) or target.startswith("#") or "{" in target:
            return  # web link, anchor, or a template's {placeholder}
        checked += 1
        path = (f.parent / urllib.parse.unquote(target.split("#")[0])).resolve()
        if not path.exists():
            broken.append(f"{rel}: {target}")
        else:
            record_edge(rel, path, f)

    def resolve_wikilink(f, target):
        norm = urllib.parse.unquote(target).replace("\\", "/").strip()
        if norm.startswith("./"):
            norm = norm[2:]
        candidates = []
        if "/" in norm:
            for base in (f.parent, root):
                p = (base / norm).resolve()
                candidates.append(p)
                if not p.suffix:
                    candidates.append(p.with_suffix(".md"))
            for p in candidates:
                if p.exists():
                    return p
            key = norm[:-3].lower() if norm.lower().endswith(".md") else norm.lower()
            return by_rel_no_ext.get(key)
        for p in ((f.parent / norm).resolve(), (f.parent / f"{norm}.md").resolve(), (root / norm).resolve()):
            if p.exists():
                return p
        stem = norm[:-3].lower() if norm.lower().endswith(".md") else norm.lower()
        hits = by_stem.get(stem)
        if hits:
            return hits[0]
        return None

    def wikilink(f, rel, raw):
        nonlocal checked
        target = raw.split("|", 1)[0].strip().split("#", 1)[0].strip()
        if not target or re.match(r"^[a-z]+:", target) or "{" in target:
            return
        checked += 1
        hit = resolve_wikilink(f, target)
        if hit is None:
            msg = f"{rel}: [[{raw}]]"
            if allow_dangling_wiki:
                warnings.append(msg)
            else:
                broken.append(msg)
        else:
            record_edge(rel, hit, f)

    for f in files:
        rel = f.relative_to(root).as_posix()
        front, body = front_matter(f.read_text(encoding="utf-8-sig", errors="replace"))
        for m in LINK_KEYS.finditer(front):
            val = m.group(1)
            for wm in WIKILINK.finditer(val):
                wikilink(f, rel, wm.group(1))
            val_no_wiki = WIKILINK.sub("", val)
            for target in re.findall(r"[^\s\[\],\"']+\.md\b", val_no_wiki):
                link(f, rel, target)
        title = field(front, "title")
        in_inputs = False
        for line in lines_outside_fences(body):
            h = HEADING.match(line)
            if h:
                in_inputs = h.group(2).strip().lower() == "inputs"
                title = title or (h.group(2) if h.group(1) == "#" else "")
                continue
            imp = IMPORT.match(line.strip())
            if imp and not re.match(r"^(~|/|[A-Za-z]:)", imp.group(1)):  # home or absolute paths aren't the tree's
                link(f, rel, imp.group(1))
            for m in LINK.finditer(line):
                link(f, rel, m.group(1)[1:-1] if m.group(1).startswith("<") else m.group(1))
            for wm in WIKILINK.finditer(INLINE_CODE.sub("", line)):
                wikilink(f, rel, wm.group(1))
            if in_inputs and re.match(r"\s*[-*]\s", line):
                strict = "reference" in line.lower()  # every-run inputs must already exist
                for m in TICK.finditer(line):
                    p = m.group(1)
                    if not looks_like_path(p):
                        continue
                    checked += 1
                    hits = [(f.parent / p).resolve(), (root / p).resolve()]
                    if not any(h.exists() or (not strict and h.parent.is_dir()) for h in hits):
                        broken.append(f"{rel}: input `{p}`")
        nodes.append({"node": rel, "type": field(front, "type"), "title": title or f.stem,
                      "description": field(front, "description"), "tags": field(front, "tags")})

    if graph_out:
        try:
            where = Path(os.path.relpath(root, graph_out.parent)).as_posix()
        except ValueError:  # another drive
            where = root.as_posix()
        with graph_out.open("w", encoding="utf-8", newline="\n") as out:
            out.write(json.dumps({"root": where}) + "\n")
            for n in nodes:
                out.write(json.dumps(n, ensure_ascii=False) + "\n")
            for a, b in dict.fromkeys(edges):
                out.write(json.dumps({"edge": [a, b]}, ensure_ascii=False) + "\n")

    for w in warnings:
        print(f"WARN {w}")
    for b in broken:
        print(b)
    warn_suffix = f", {len(warnings)} dangling wikilinks" if warnings else ""
    print(f"{len(files)} files, {checked} links and inputs checked, {len(broken)} broken{warn_suffix}")
    sys.exit(1 if broken else 0)


if __name__ == "__main__":
    main()
