#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 .mrpack 里放在 overrides/ 下的公会自制 mod 提升为索引条目，指向我们自己的 CDN。

背景：PCL 导出整合包时，本地 jar 会被塞进 overrides/mods/（整包随包分发），
mrpack_source.py 的 redirect 只能改已存在于 modrinth.index.json 的条目，
所以这类“本地 mod”必须先提升为索引条目，才能走 CDN。

用法：
  python promote-guild-mods.py xuanjian-pack.mrpack ^
      --match "overrides/mods/xuanjian*.jar" ^
      --base-url https://mc-cdn.xuanjian.top ^
      --subdir guild ^
      --out xuanjian-pack.cdn.mrpack

自动推断：文件名 `xuanjianmod-1.0.1.jar` → mod-id=xuanjianmod, 版本=1.0.1
CDN 对象名：mods/<subdir>/<mod-id>/xuanjian.mod-<版本>-<SHA1>.jar
（与 scripts/mc-mirror/upload-mod.js 的命名一致）
"""
import argparse
import fnmatch
import hashlib
import json
import pathlib
import re
import sys
import zipfile

INDEX_NAME = "modrinth.index.json"


def parse_name(basename: str) -> tuple[str, str]:
    """xuanjianmod-1.0.1.jar -> ('xuanjianmod', '1.0.1')"""
    stem = basename[:-4] if basename.lower().endswith(".jar") else basename
    m = re.match(r"^(?P<id>[A-Za-z0-9_.]+?)-(?P<ver>\d[A-Za-z0-9_.\-+]*)$", stem)
    if not m:
        raise ValueError(f"无法从文件名推断 mod 与版本：{basename}（期望 <id>-<version>.jar）")
    return m.group("id"), m.group("ver")


def cdn_key(subdir: str, mod_id: str, version: str, sha1: str) -> str:
    folder = f"mods/{subdir.strip('/')}" if subdir else "mods"
    return f"{folder}/{mod_id}/xuanjian.mod-{version}-{sha1}.jar"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="把 overrides/ 下的公会 mod 提升为索引条目并指向 CDN")
    ap.add_argument("mrpack", type=pathlib.Path)
    ap.add_argument("--match", nargs="+", required=True, help="zip 内路径通配符，如 overrides/mods/xuanjian*.jar")
    ap.add_argument("--base-url", required=True, help="CDN 根，如 https://mc-cdn.xuanjian.top")
    ap.add_argument("--subdir", default="guild", help="mods/<subdir>/ 下的二级目录，默认 guild")
    ap.add_argument("--env-client", default="required", choices=["required", "optional", "unsupported"])
    ap.add_argument("--env-server", default="unsupported", choices=["required", "optional", "unsupported"])
    ap.add_argument("--out", help="输出文件，默认 <原名>.cdn.mrpack")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    base = args.base_url.rstrip("/")
    src = args.mrpack
    if not src.is_file():
        print(f"错误：找不到 {src}", file=sys.stderr)
        return 2

    with zipfile.ZipFile(src, "r") as zin:
        names = zin.namelist()
        if INDEX_NAME not in names:
            print(f"错误：不是 Modrinth 格式整合包（缺 {INDEX_NAME}）", file=sys.stderr)
            return 2
        index = json.loads(zin.read(INDEX_NAME).decode("utf-8"))
        files = index.setdefault("files", [])

        targets = [n for n in names if any(fnmatch.fnmatch(n, p) for p in args.match)]
        if not targets:
            print(f"错误：zip 内没有路径匹配 {args.match}", file=sys.stderr)
            return 2

        existing = {f.get("path"): f for f in files}
        new_entries = []
        print(f"把 {len(targets)} 个 overrides 文件提升为 CDN 条目：")
        for name in targets:
            data = zin.read(name)
            sha1 = hashlib.sha1(data).hexdigest()
            sha512 = hashlib.sha512(data).hexdigest()
            basename = pathlib.PurePosixPath(name).name
            mod_id, version = parse_name(basename)
            key = cdn_key(args.subdir, mod_id, version, sha1)
            url = f"{base}/{key}"
            dest_path = f"mods/{basename}"
            entry = {
                "path": dest_path,
                "hashes": {"sha1": sha1, "sha512": sha512},
                "env": {"client": args.env_client, "server": args.env_server},
                "downloads": [url],
                "fileSize": len(data),
            }
            if dest_path in existing:
                # 已有同名索引条目：就近合并，CDN 放首位
                old = existing[dest_path]
                rest = [u for u in (old.get("downloads") or []) if u != url]
                old["downloads"] = [url] + rest
                old.setdefault("hashes", {}).update(entry["hashes"])
                old.setdefault("env", entry["env"])
                print(f"  {name}\n      → 合并到已有条目 {dest_path}")
            else:
                new_entries.append(entry)
                print(f"  {name}\n      → {dest_path}  ({len(data)/1048576:.2f} MB)")
            print(f"      URL  {url}")
            print(f"      CDN 需上传为：{key}")

        files.extend(new_entries)
        payload = json.dumps(index, ensure_ascii=False, indent=2).encode("utf-8")

        if args.dry_run:
            print(f"\n[dry-run] 将新增 {len(new_entries)} 条索引、移除 {len(targets)} 个 overrides 文件，未写盘。")
            return 0

        out = pathlib.Path(args.out) if args.out else src.with_suffix(".cdn.mrpack")
        skip = set(targets)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zout:
            for info in zin.infolist():
                if info.filename in skip:
                    continue
                if info.filename == INDEX_NAME:
                    zout.writestr(info, payload)
                else:
                    zout.writestr(info, zin.read(info.filename))

    size_mb = out.stat().st_size / 1048576
    print(f"\n已写出：{out}  ({size_mb:.1f} MB)")
    print(f"索引条目：{len(files)} 条（新增 {len(new_entries)}）；overrides 已移除 {len(targets)} 个 jar")
    print("\n下一步：先确认上面每个 CDN 对象都已上传且 SHA-1 一致，再发布整合包。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
