"""Read-only annual IPC comparison for recent WIPO master files (Python 3.10+)."""
import argparse
import csv
import hashlib
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZipFile

KINDS = set("scum123456789AB")


def symbol(raw):
    if re.fullmatch(r"[A-H](?:\d\d[A-Z]?)?", raw):
        return raw
    if not re.fullmatch(r"[A-H]\d\d[A-Z]\d{10}", raw):
        raise ValueError(f"Invalid WIPO symbol {raw!r}")
    return raw[:4] + str(int(raw[4:8])) + "/" + raw[8:10] + raw[10:].rstrip("0")


def xml(path, prefix):
    with ZipFile(path) as archive:
        name, = [s for s in archive.namelist() if s.startswith(prefix) and s.endswith(".xml")
                 and "Core" not in s]
        return ET.fromstring(archive.read(name))


def scheme(path):
    tree = xml(path, "EN_ipc_scheme_")
    version = tree.attrib["edition"]
    result = {}
    for entry in tree.iterfind(".//{*}ipcEntry"):
        kind = entry.get("kind")
        if kind not in KINDS or entry.find("./{*}textBody/{*}deleted") is not None:
            continue
        code = symbol(entry.attrib["symbol"])
        title = entry.find("./{*}textBody/{*}title")
        if code in result or title is None:
            raise ValueError(f"Missing title or duplicate {version} {code}")
        text = " ".join(" ".join(title.itertext()).split())
        refs = [symbol(node.attrib[attr]) for node in title.iter()
                for attr in ("ref", "endRef") if attr in node.attrib]
        result[code] = (kind, text, " ".join(refs))
    if set("ABCDEFGH") - result.keys():
        raise ValueError(f"Incomplete scheme {version}")
    for code in result:
        if len(code) == 1:
            continue
        parent = (code[:1] if len(code) == 3 else code[:3] if len(code) == 4 else
                  code[:4] if code.endswith("/00") else code.split("/")[0] + "/00")
        if parent not in result:
            raise ValueError(f"Missing parent {version} {code} {parent}")
    return version, result


def compare(directory, old, new, output, cn):
    files = [directory / f"ipc_scheme_{v}.zip" for v in (old, new)]
    files.extend(directory / f"ipc_{name}_{new}.zip" for name in ("concordancelist", "compilation"))
    earlier, a = scheme(files[0])
    later, b = scheme(files[1])
    rcl, changes = xml(files[2], "ipc_concordancelist_"), xml(files[3], "EN_ipc_compilation_")
    if not (earlier == old == rcl.get("from-version") and later == new == rcl.get("to-version")
            and later == changes.get("edition") and earlier < later):
        raise ValueError("Edition mismatch between schemes, RCL and compilation")
    links = set()
    for row in rcl:
        source = symbol(row.attrib["from-symbol"])
        for target in row:
            dest = symbol(target.attrib["to-symbol"])
            if source not in a or dest not in b or (source, dest) in links:
                raise ValueError(f"Invalid or repeated relation {source} {dest}")
            links.add((source, dest))
    added, removed = b.keys() - a.keys(), a.keys() - b.keys()
    moved = {src for src, dst in links if src == dst}
    for tag, observed in (("N", added), ("D", removed), ("C", moved)):
        expected = [symbol(e.attrib["symbol"]) for e in changes
                    if e.get("kind") in KINDS and e.get("amendmentType") == tag]
        if len(expected) != len(observed) or observed != set(expected):
            raise ValueError(f"Compilation mismatch {tag} {sorted(observed ^ set(expected))[:20]}")
    texts = [{}, {}]
    if cn:
        for i, (path, data) in enumerate(zip(cn, (a, b))):
            text = json.loads(path.read_text(encoding="utf-8-sig"))
            if text.keys() != data.keys() or any(not isinstance(t, str) or not t.strip() for t in text.values()):
                raise ValueError(f"Incomplete Chinese text snapshot {path}")
            texts[i] = text
        files.extend(cn)
    rows = []
    counts = {}
    for code in sorted(a.keys() | b.keys()):
        before, after = a.get(code, ("", "", "")), b.get(code, ("", "", ""))
        first, second = (x.get(code, "") for x in texts)
        tags = []
        if code in added or code in removed:
            tags.append("新增" if code in added else "删除")
        else:
            if code in moved:
                tags.append("同号位置变化")
            for i, name in enumerate(("层级", "英文题名", "引用")):
                if before[i] != after[i]:
                    tags.append(name)
            if first != second:
                tags.append("中文文本")
        if tags:
            for tag in tags:
                counts[tag] = counts.get(tag, 0) + 1
            rows.append([code, "、".join(tags), *before, *after, first, second])
    result = dict(old=old, new=new, oldSize=len(a), newSize=len(b), differences=counts,
                  relations=len(links), chinese=bool(cn),
                  missingTargets=sorted(removed - {s for s, t in links}),
                  missingSources=sorted(added - {t for s, t in links}),
                  sha256={p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in files})
    output.mkdir(parents=True, exist_ok=True)
    for name, headers, data in [
        ("diff", ["号码", "差异", "原层级", "原英文", "原引用", "新层级", "新英文", "新引用", "原中文", "新中文"], rows),
        ("forward", ["原号", "转入"], sorted(links)),
        ("reverse", ["新号", "来源"], sorted((b, a) for a, b in links)),
    ]:
        with (output / f"{new}-{name}.csv").open("w", newline="", encoding="utf-8-sig") as stream:
            writer = csv.writer(stream)
            writer.writerow(headers)
            writer.writerows(data)
    (output / f"{new}-report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf8")
    print(old, new, len(a), len(b), len(links), counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="WIPO ZIP folder")
    parser.add_argument("old", help="YYYYMMDD")
    parser.add_argument("new", help="YYYYMMDD")
    parser.add_argument("output", type=Path)
    parser.add_argument("--cn", nargs=2, type=Path, help="Optional verified symbol-to-title JSON snapshots")
    args = parser.parse_args()
    compare(**vars(args))
