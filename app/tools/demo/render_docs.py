"""把提交版 Markdown 渲染为带页眉页脚的匿名 PDF（Python markdown + 本机 Chrome）。"""
from __future__ import annotations

import re
import subprocess
import tempfile
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "deliverables"
OUT.mkdir(exist_ok=True)

DOCS = [
    ("01-需求规格说明书-v1.md", "01-需求规格说明书-v1.3.pdf", "继续 · 需求规格说明书 v1.3"),
    ("02-初赛项目计划书.md", "02-初赛项目计划书-v2.2.pdf", "继续 · 初赛项目计划书 v2.2"),
]

CSS = """
@page { margin: 17mm 14mm 18mm 14mm; }
* { box-sizing: border-box; }
body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; color:#1b2320; font-size:10pt; line-height:1.68; margin:0; }
h1 { font-size:23pt; color:#0a4f49; margin:0 0 12px; letter-spacing:.02em; line-height:1.3; border-bottom:2px solid #0f766e; padding-bottom:10px; }
h2 { font-size:15pt; color:#0a4f49; margin:22px 0 8px; padding-bottom:4px; border-bottom:1px solid #d8d5cb; page-break-after:avoid; }
h3 { font-size:12pt; color:#0f766e; margin:16px 0 6px; page-break-after:avoid; }
p { margin:6px 0; orphans:2; widows:2; }
blockquote { margin:10px 0; padding:7px 12px; border-left:3px solid #d9b36c; background:#faf6eb; color:#35453f; page-break-inside:avoid; }
blockquote p { margin:3px 0; }
code { font-family:Consolas,"Microsoft YaHei",monospace; font-size:8.8pt; background:#f1efe8; color:#28443c; padding:1px 4px; border-radius:3px; overflow-wrap:anywhere; }
pre { background:#102e2a; color:#f2f5f3; border-radius:8px; padding:10px 12px; font-size:8.5pt; white-space:pre-wrap; page-break-inside:avoid; }
pre code { background:transparent; color:inherit; padding:0; }
ul,ol { margin:5px 0 8px; padding-left:23px; }
li { margin:2px 0; }
table { border-collapse:collapse; width:100%; margin:8px 0 12px; font-size:8.7pt; line-height:1.55; table-layout:auto; }
thead { display:table-header-group; }
tr { page-break-inside:avoid; }
th { background:#e6efed; color:#18443f; text-align:left; font-weight:700; }
th,td { border:1px solid #cfcbc0; padding:5px 7px; vertical-align:top; overflow-wrap:anywhere; }
tbody tr:nth-child(even) td { background:#fbfaf7; }
strong { color:#102e2a; }
a { color:#0f766e; text-decoration:none; }
hr { border:none; border-top:1px solid #d8d5cb; margin:18px 0; }
"""


def main() -> None:
    for src_name, pdf_name, title in DOCS:
        text = (ROOT / src_name).read_text(encoding="utf-8")
        body = markdown.markdown(text, extensions=["tables", "fenced_code", "sane_lists"])
        html = (
            "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
            f"<title>{title}</title><style>{CSS}</style></head><body>{body}</body></html>"
        )
        with tempfile.TemporaryDirectory(prefix="jixu-doc-") as td:
            html_file = Path(td) / "doc.html"
            html_file.write_text(html, encoding="utf-8")
            pdf_path = OUT / pdf_name
            # 使用独立无头 Chrome 的 print-to-pdf，不依赖全局 pandoc / Office。
            chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
            args = [
                chrome, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                f"--print-to-pdf={pdf_path}", html_file.as_uri(),
            ]
            subprocess.run(args, check=True, timeout=120)
            print("PDF", pdf_path.name, pdf_path.stat().st_size)


if __name__ == "__main__":
    main()
