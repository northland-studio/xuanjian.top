#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mrpack_source.py —— 改写 .mrpack 中指定文件的下载地址，使其定向到工会 CDN。

设计背景
--------
PCL2-DLPatched 在安装 Modrinth 整合包时（ModModpack.InstallPackModrinth），
对 modrinth.index.json 里每个文件的 `downloads` 数组做了如下处理：

    Urls = File("downloads").SelectMany(ParseCurseForgeDownloadUrls)   ' 展开 CurseForge 备用域名
    Urls.AddRange(Urls.Select(DlSourceModGet))                         ' 追加各自的镜像地址
    Urls = ParseModrinthTrackArguments(Urls, ...)                      ' 追加 / 去重
    Urls = Urls.Distinct

最终交给 NetFile，而 NetFile.GetSource(0) 从 Sources(0) 开始取第一个可用的源。
=> **downloads 数组的顺序就是下载优先级**，第一个元素会被优先尝试。

因此只要把目标 mod 的 CDN 地址放在 downloads 数组的**首位**，
PCL 就会优先从工会 CDN 拉取；CDN 不可用时自动回落到原地址。

这样做的意义
------------
* 只影响 `.mrpack` 文件本身，**不修改启动器代码**，不影响任何其他下载行为。
* 其余 mod 的 downloads 原样保留，继续走 Modrinth/CurseForge 等常规源，
  **不违反上游作者的分发协议**。
* CDN 只承载工会自制内容，流量与版权风险都可控。

用法
----
    # 列出整合包里的文件（先看看哪个是工会自制 mod）
    python mrpack_source.py list 工会整合包.mrpack

    # 把指定文件定向到 CDN（其余文件不动）
    python mrpack_source.py redirect 工会整合包.mrpack ^
        --match "mods/玄剑核心*.jar" ^
        --base-url https://mc-cdn.xuanjian.top

    # 干跑，只看结果不写文件
    python mrpack_source.py redirect in.mrpack --match "..." --base-url ... --dry-run
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import io
import json
import pathlib
import sys
import zipfile

INDEX_NAME = "modrinth.index.json"


# --------------------------------------------------------------------------- #
# 工具函数
# --------------------------------------------------------------------------- #

def sha1_of_bytes(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()


def sha512_of_bytes(data: bytes) -> str:
    return hashlib.sha512(data).hexdigest()


class Mrpack:
    """一个已打开的 .mrpack，持有 index 与其原始 zip 内容。"""

    def __init__(self, path: pathlib.Path) -> None:
        self.path = path
        self._zip = zipfile.ZipFile(path, "r")
        raw = self._zip.read(INDEX_NAME)
        self.index = json.loads(raw.decode("utf-8"))
        self._infos = self._zip.infolist()

    def close(self) -> None:
        self._zip.close()

    def __enter__(self) -> "Mrpack":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    @property
    def files(self) -> list[dict]:
        return self.index.get("files", []) or []

    def match(self, patterns: list[str]) -> list[dict]:
        """按 shell 通配符匹配 files[].path。"""
        out = []
        for f in self.files:
            p = f.get("path", "")
            if any(fnmatch.fnmatch(p, pat) or fnmatch.fnmatch(p.lower(), pat.lower())
                   for pat in patterns):
                out.append(f)
        return out

    def rebuild(self, out_path: pathlib.Path) -> None:
        """用修改后的 index 重新打包成新的 .mrpack。"""
        self._zip.close()
        src = zipfile.ZipFile(self.path, "r")
        try:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as dst:
                # index 必须写在最前面，虽然规范只要求存在于根目录
                dst.writestr(INDEX_NAME, json.dumps(
                    self.index, ensure_ascii=False, indent=2).encode("utf-8"))
                for info in src.infolist():
                    if info.filename == INDEX_NAME:
                        continue
                    dst.writestr(info, src.read(info.filename))
            out_path.write_bytes(buf.getvalue())
        finally:
            src.close()


def cdn_filename(sha1: str, version: str) -> str:
    """工会 mod 在 CDN 上的文件名：xuanjian.mod-<Version>-<SHA1>.jar"""
    return f"xuanjian.mod-{version}-{sha1}.jar"


def cdn_url_for(base_url: str, sha1: str, filename: str, layout: str,
                version: str = "", subdir: str = "") -> str:
    """按约定生成 CDN 上的文件地址。

    layout = "named"（默认）：mods/<子目录>/xuanjian.mod-<Version>-<SHA1>.jar
        文件名内嵌 SHA-1，因此「CDN 只保留一个正式版、发布时覆盖」与「旧客户端仍可用」
        这两件事可以同时成立：内容变了文件名就跟着变，旧包引用的旧文件自然还在。
    layout = "flat"：mods/<子目录>/<原文件名>，内容变更需自行确保不覆盖掉旧版本。
    """
    from urllib.parse import quote

    base = base_url.rstrip("/")
    parts = [base, "mods"]
    if subdir:
        parts.append(subdir.strip("/"))
    if layout == "named":
        if not version:
            raise ValueError("layout=named 需要 --mod-version（用于拼文件名）")
        parts.append(quote(cdn_filename(sha1, version)))
    elif layout == "flat":
        parts.append(quote(filename))
    else:
        raise ValueError(f"未知的 layout：{layout}")
    return "/".join(parts)


# --------------------------------------------------------------------------- #
# 子命令
# --------------------------------------------------------------------------- #

def cmd_list(args: argparse.Namespace) -> int:
    with Mrpack(args.mrpack) as pack:
        print(f"整合包：{pack.path}")
        print(f"  名称：{pack.index.get('name')}")
        print(f"  版本：{pack.index.get('versionId')}")
        print(f"  依赖：{json.dumps(pack.index.get('dependencies', {}), ensure_ascii=False)}")
        print(f"  文件数：{len(pack.files)}")
        print()
        for f in pack.files:
            sha1 = f.get("hashes", {}).get("sha1", "?")
            urls = f.get("downloads", []) or []
            host = "?"
            if urls:
                from urllib.parse import urlparse
                host = urlparse(urls[0]).netloc or "?"
            size = f.get("fileSize")
            size_s = f"{size/1024/1024:.2f} MB" if isinstance(size, int) else "?"
            print(f"  {f.get('path')}")
            print(f"      sha1={sha1}")
            print(f"      来源={host}  大小={size_s}  候选URL数={len(urls)}")
    return 0


def cmd_redirect(args: argparse.Namespace) -> int:
    if args.layout == "named" and not args.mod_version:
        print("错误：--layout named 需要同时提供 --mod-version（如 --mod-version 1.0.0）",
              file=sys.stderr)
        return 2
    base_url = args.base_url.rstrip("/")
    with Mrpack(args.mrpack) as pack:
        targets = pack.match(args.match)
        if not targets:
            print(f"错误：没有任何文件匹配 {args.match}", file=sys.stderr)
            print("可先用 list 子命令查看文件列表。", file=sys.stderr)
            return 2

        print(f"匹配到 {len(targets)} 个文件：")
        for f in targets:
            sha1 = f.get("hashes", {}).get("sha1", "")
            filename = pathlib.PurePosixPath(f.get("path", "")).name
            url = cdn_url_for(base_url, sha1, filename, args.layout,
                              version=args.mod_version, subdir=args.subdir)
            # 去重后放首位，保证 PCL 优先尝试 CDN
            rest = [u for u in (f.get("downloads") or []) if u != url]
            f["downloads"] = [url] + rest
            print(f"  {f.get('path')}")
            print(f"      → {url}  (首位)")
            print(f"      仍保留 {len(rest)} 个回落地址")
            if args.layout == "named":
                folder = f"mods/{args.subdir.strip('/')}/" if args.subdir else "mods/"
                print(f"      CDN 需上传为：{folder}{cdn_filename(sha1, args.mod_version)}")

        if args.dry_run:
            print("\n[dry-run] 未写入文件。")
            return 0

        out = pathlib.Path(args.out) if args.out else pack.path.with_suffix(".redirect.mrpack")
        pack.rebuild(out)
        print(f"\n已写出：{out}")
        if args.out is None:
            print(f"确认无误后可用它替换原文件：")
            print(f"  Move-Item -Force '{out}' '{pack.path}'")
    return 0


def _fetch(url: str, retries: int = 3, timeout: int = 60) -> bytes:
    """带重试的下载。SSL 握手在部分网络下偶发超时，重试通常可恢复。"""
    import ssl
    import time
    import urllib.request

    ctx = ssl.create_default_context()
    last: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "PCL2-DLPatched-mrpack-tool/1.0"})
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return resp.read()
        except Exception as exc:  # noqa: BLE001
            last = exc
            if attempt < retries:
                print(f"      (第 {attempt} 次失败，重试：{exc})")
                time.sleep(2 * attempt)
    raise last  # type: ignore[misc]


def cmd_verify(args: argparse.Namespace) -> int:
    """检查整合包里指向指定 CDN 的地址是否真的能下载、且哈希匹配。"""
    base_url = args.base_url.rstrip("/")
    ok = fail = skip = 0
    with Mrpack(args.mrpack) as pack:
        for f in pack.files:
            urls = f.get("downloads") or []
            hit = [u for u in urls if u.startswith(base_url)]
            if not hit:
                skip += 1
                continue
            url = hit[0]
            sha1 = f.get("hashes", {}).get("sha1", "")
            try:
                data = _fetch(url)
                actual = sha1_of_bytes(data)
                if actual == sha1:
                    print(f"  OK    {f.get('path')}  ({len(data)} B)")
                    ok += 1
                else:
                    print(f"  哈希不符 {f.get('path')}")
                    print(f"     期望 {sha1}")
                    print(f"     实际 {actual}")
                    fail += 1
            except Exception as exc:  # noqa: BLE001
                print(f"  失败  {f.get('path')}  {url}")
                print(f"     {exc}")
                fail += 1

    print(f"\n合计：通过 {ok}，失败 {fail}，未指向该 CDN {skip}")
    return 0 if fail == 0 else 1


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=(
            "改写 .mrpack 中指定文件的下载地址，定向到工会 CDN。\n"
            "只处理你 --match 匹配到的文件，其余 mod 一个字节都不动。"
        ),
        epilog=(
            "完整流程：\n"
            "  1) list     看清包里有什么，确认哪个是工会自制 mod\n"
            "  2) redirect 把该文件的 CDN 地址放到 downloads 首位，并打印出 CDN 上该传成什么名字\n"
            "  3) verify   发布前必跑：真的下载并核对 SHA-1\n"
            "\n"
            "为什么不需要改启动器：\n"
            "  PCL 安装 .mrpack 时，每个文件的 downloads 是按顺序尝试的候选列表，\n"
            "  第一位优先。CDN 不可用会自动回落到原地址。\n"
            "\n"
            "示例：\n"
            "  python mrpack_source.py list 工会整合包.mrpack\n"
            "  python mrpack_source.py redirect 工会整合包.mrpack ^\n"
            "      --match \"mods/玄剑核心*.jar\" ^\n"
            "      --base-url https://mc-cdn.xuanjian.top ^\n"
            "      --mod-version 1.0.0\n"
            "  python mrpack_source.py verify 工会整合包.mrpack --base-url https://mc-cdn.xuanjian.top\n"
            "\n"
            "详见同目录的 使用说明.md 或 MRPACK-CDN.md。"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="列出整合包内的文件")
    p_list.add_argument("mrpack", type=pathlib.Path)
    p_list.set_defaults(func=cmd_list)

    p_red = sub.add_parser("redirect", help="把匹配文件的 CDN 地址放到 downloads 首位")
    p_red.add_argument("mrpack", type=pathlib.Path)
    p_red.add_argument("--match", nargs="+", required=True,
                       help="匹配 files[].path 的通配符，可多个（如 'mods/玄剑*.jar'）")
    p_red.add_argument("--base-url", required=True,
                       help="CDN 根地址，如 https://mc-cdn.xuanjian.top")
    p_red.add_argument("--layout", choices=["named", "flat"], default="named",
                       help="CDN 命名方式：named=xuanjian.mod-<版本>-<sha1>.jar（默认，含 sha1 故新旧版本互不覆盖）；"
                            "flat=沿用原文件名")
    p_red.add_argument("--mod-version", default="",
                       help="该 mod 自己的版本号（不是整合包版本），用于拼文件名，如 1.0.0。"
                            "layout=named 时必填")
    p_red.add_argument("--subdir", default="guild",
                       help="mods 下的子目录，默认 guild，即 mods/guild/；传空串则直接放 mods/")
    p_red.add_argument("--out", help="输出文件，默认 <原名>.redirect.mrpack")
    p_red.add_argument("--dry-run", action="store_true", help="只打印，不写文件")
    p_red.set_defaults(func=cmd_redirect)

    p_ver = sub.add_parser("verify", help="校验指向 CDN 的地址可下载且哈希正确")
    p_ver.add_argument("mrpack", type=pathlib.Path)
    p_ver.add_argument("--base-url", required=True,
                       help="CDN 根地址，只校验以它开头的地址；其余文件会被跳过")
    p_ver.set_defaults(func=cmd_verify)

    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
