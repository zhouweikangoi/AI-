"""构建提交压缩包与校验和；只读取工作区，产物写到 deliverables/。"""
from __future__ import annotations

import hashlib
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DELIVER = ROOT / "deliverables"
ZIP = DELIVER / "继续-初赛提交材料.zip"
TOP = "继续-初赛提交材料"

EXCLUDED_DIR_NAMES = {".git", "node_modules", "data", "deliverables", "__pycache__", ".pytest_cache", ".mypy_cache"}
EXCLUDED_SUFFIXES = {".miora", ".log", ".tmp", ".swp"}


def wanted(path: Path) -> bool:
    rel = path.relative_to(ROOT)
    if any(part in EXCLUDED_DIR_NAMES for part in rel.parts):
        return False
    if path.suffix.lower() in EXCLUDED_SUFFIXES:
        return False
    if path.name in {".DS_Store", "Thumbs.db", "spaces.json"}:
        return False
    # 测试/打包缓存
    if rel.parts[:1] == ("app",) and len(rel.parts) > 2 and rel.parts[1] in {"node_modules"}:
        return False
    return True


def add_file(zf: zipfile.ZipFile, arcname: str, src: Path) -> None:
    info = zipfile.ZipInfo(arcname, date_time=(2026, 12, 20, 18, 30, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    zf.writestr(info, src.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def main() -> None:
    files = sorted(p for p in ROOT.rglob("*") if p.is_file() and wanted(p))
    # 根目录提交文档（PDF 用 deliverables 中刚渲染的版本，文档正文沿用根目录 Markdown）
    docs = [
        "README.md", "RUN.md", ".gitignore",
        "01-需求规格说明书-v1.md", "02-初赛项目计划书.md",
        "03-演示视频脚本.md", "04-开源与AI使用说明.md", "05-测试验证记录.md",
        "06-提交与匿名检查清单.md",
    ]
    for name in docs:
        if not (ROOT / name).exists():
            raise FileNotFoundError(name)
    # 用集合保证这些根目录文档只写入一次
    docset = set(docs)
    with zipfile.ZipFile(ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in files:
            rel = path.relative_to(ROOT).as_posix()
            if rel in docset:
                continue
            if rel.startswith("app/") and rel.endswith(".png") and not rel.startswith("app/dist/"):
                continue  # 源码包不带开发截图；测试截图留在根 screenshots/
            add_file(zf, f"{TOP}/{rel}", path)
        for name in docs:
            add_file(zf, f"{TOP}/{name}", ROOT / name)
        # PDF 计划书/需求书 + 视频资料 + 验证日志放到包内显眼位置
        for name in [
            "01-需求规格说明书-v1.3.pdf", "02-初赛项目计划书-v2.2.pdf",
            "继续-初赛演示视频.mp4", "继续-初赛演示视频.srt", "继续-初赛演示视频-封面.png",
        ]:
            add_file(zf, f"{TOP}/{name}", DELIVER / name)
        for log in sorted((DELIVER / "验证日志").glob("*.txt")):
            add_file(zf, f"{TOP}/验证日志/{log.name}", log)
        # 离线清单随包（校验和只覆盖包内主要成品与关键源码文件，完整哈希表在包外另附）
        manifest = []
        for p in [ROOT / "02-初赛项目计划书.md", ROOT / "app/src/deviceModes.ts", ROOT / "server/server.mjs"]:
            manifest.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(ROOT).as_posix()}")
        add_file(zf, f"{TOP}/PACKAGE-README.txt", DELIVER / "PACKAGE-README.txt")
    print("ZIP", ZIP.name, ZIP.stat().st_size)
    sums = []
    for p in sorted(DELIVER.iterdir()):
        if p.is_file() and p.name not in {"SHA256SUMS.txt", ZIP.name}:
            sums.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}")
    sums.append(f"{hashlib.sha256(ZIP.read_bytes()).hexdigest()}  {ZIP.name}")
    (DELIVER / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
    print("files:", sum(1 for _ in zipfile.ZipFile(ZIP).namelist()))
    print("size MB:", round(ZIP.stat().st_size / 1024 / 1024, 2))
    print("sha256:", hashlib.sha256(ZIP.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
