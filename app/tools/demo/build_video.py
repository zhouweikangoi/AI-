"""把配音、画面片段与字幕装配成 1080p 演示视频（仅用 Python 标准库 + ffmpeg）。"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import wave
from pathlib import Path

DEMO = Path(__file__).resolve().parent
ROOT = DEMO.parents[2]
BUILD = Path(os.environ.get("VIDEO_BUILD", Path(os.environ.get("TEMP", ".")) / "jixu-video-build"))
STILLS = BUILD / "stills"
LIVE = BUILD / "live"
AUDIO = BUILD / "audio"
ENC = BUILD / "encoded"
OUT = ROOT / "deliverables"
OUT.mkdir(exist_ok=True)
ENC.mkdir(exist_ok=True)
FPS = 30
W, H = 1920, 1080
LEAD, GAP, TAIL = 0.6, 0.4, 0.5
FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
FFPROBE = shutil.which("ffprobe") or "ffprobe"


def run(args: list[str], cwd: Path | None = None) -> None:
    print("+", " ".join(str(a) for a in args[:8]), "..." if len(args) > 8 else "")
    subprocess.run(args, cwd=cwd, check=True)


def read_wav(path: Path) -> tuple[wave._wave_params, bytes]:
    with wave.open(str(path), "rb") as w:
        return w.getparams(), w.readframes(w.getnframes())


def ass_time(sec: float) -> str:
    cs = int(round(sec * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def build_timeline_and_audio() -> dict:
    scenes = json.loads((BUILD / "scenes.json").read_text(encoding="utf-8"))
    out_scenes = []
    pcm = bytearray()
    sr = None
    cursor_samples = 0
    # 先确定格式统一
    for scene in scenes:
        for cue in scene["cues"]:
            params, _ = read_wav(AUDIO / cue["file"])
            if params.nchannels != 1 or params.sampwidth != 2 or params.framerate != 22050:
                raise RuntimeError(f"unexpected wav format: {params}")
            sr = params.framerate
    sr = sr or 22050
    lead_n = int(round(LEAD * sr))
    gap_n = int(round(GAP * sr))
    tail_n = int(round(TAIL * sr))
    silent_cache: dict[int, bytes] = {}

    def silence(n: int) -> bytes:
        if n not in silent_cache:
            silent_cache[n] = b"\x00\x00" * n
        return silent_cache[n]

    for scene in scenes:
        scene_start = cursor_samples / sr
        pcm.extend(silence(lead_n))
        cursor_samples += lead_n
        cues_out = []
        for i, cue in enumerate(scene["cues"]):
            if i:
                pcm.extend(silence(gap_n))
                cursor_samples += gap_n
            params, data = read_wav(AUDIO / cue["file"])
            frames = params.nframes
            start = cursor_samples / sr
            pcm.extend(data)
            cursor_samples += frames
            cues_out.append({"start": start, "end": cursor_samples / sr, "text": cue["text"]})
        pcm.extend(silence(tail_n))
        cursor_samples += tail_n
        dur = cursor_samples / sr - scene_start
        out_scenes.append({"id": scene["id"], "title": scene["title"], "start": scene_start, "duration": dur, "cues": cues_out})
    total = cursor_samples / sr
    with wave.open(str(BUILD / "narration.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(bytes(pcm))
    timeline = {"fps": FPS, "width": W, "height": H, "total": total, "scenes": out_scenes}
    (BUILD / "timeline.json").write_text(json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8")
    return timeline


def write_ass(timeline: dict) -> None:
    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {W}",
        f"PlayResY: {H}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "YCbCr Matrix: TV.709",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        # BorderStyle=3：底框；BackColour alpha=33（约 80% 不透明）墨绿底，白字。
        "Style: Narration,Microsoft YaHei,44,&H00FFFFFF,&H000000FF,&H00272B15,&H33272B15,-1,0,0,0,100,100,0,0,3,12,0,2,200,200,36,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    for scene in timeline["scenes"]:
        for cue in scene["cues"]:
            text = cue["text"].replace("\n", " ").replace("{", "（").replace("}", "）")
            lines.append(f"Dialogue: 0,{ass_time(cue['start'])},{ass_time(cue['end'])},Narration,,0,0,0,,{text}")
    (BUILD / "narration.ass").write_text("\n".join(lines) + "\n", encoding="utf-8-sig")


def write_srt(timeline: dict) -> None:
    def srt_time(sec: float) -> str:
        ms = int(round(sec * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    lines = []
    n = 0
    for scene in timeline["scenes"]:
        for cue in scene["cues"]:
            n += 1
            lines.extend([str(n), f"{srt_time(cue['start'])} --> {srt_time(cue['end'])}", cue["text"], ""])
    (OUT / "继续-初赛演示视频.srt").write_text("\n".join(lines), encoding="utf-8-sig")


def encode_live(scene_id: str, duration: float) -> Path:
    src = LIVE / scene_id
    info = json.loads((src / "frames.json").read_text(encoding="utf-8"))
    frames = info["frames"]
    if not frames:
        raise RuntimeError(f"no frames for {scene_id}")
    lines = ["ffconcat version 1.0"]
    for i, frame in enumerate(frames):
        nxt = frames[i + 1]["t"] / 1000.0 if i + 1 < len(frames) else duration
        d = max(0.001, nxt - frame["t"] / 1000.0)
        lines.append(f"file '{(src / frame['file']).as_posix()}'")
        lines.append(f"duration {d:.4f}")
    # concat demuxer 要求最后一项重复
    lines.append(f"file '{(src / frames[-1]['file']).as_posix()}'")
    list_file = src / "concat.txt"
    list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    dst = ENC / f"{scene_id}.mp4"
    run([
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(list_file),
        "-vf", f"scale={W}:{H}:flags=lanczos,fps={FPS},format=yuv420p",
        "-t", f"{duration:.4f}", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-r", str(FPS), "-video_track_timescale", "90000", "-movflags", "+faststart", str(dst),
    ])
    return dst


def encode_stills(scene_id: str, segments: list[tuple[str, float, float]]) -> Path:
    lines = ["ffconcat version 1.0"]
    for image, start, end in segments:
        d = max(0.001, end - start)
        path = (STILLS / image).as_posix()
        lines.append(f"file '{path}'")
        lines.append(f"duration {d:.4f}")
    lines.append(f"file '{(STILLS / segments[-1][0]).as_posix()}'")
    list_file = BUILD / f"{scene_id}.txt"
    list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    dst = ENC / f"{scene_id}.mp4"
    total = segments[-1][2] - segments[0][1]
    run([
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(list_file),
        "-vf", f"fps={FPS},scale={W}:{H},format=yuv420p",
        "-t", f"{total:.4f}", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-r", str(FPS), "-video_track_timescale", "90000", "-movflags", "+faststart", str(dst),
    ])
    return dst


def main() -> None:
    timeline = build_timeline_and_audio()
    write_ass(timeline)
    write_srt(timeline)
    sc = {s["id"]: s for s in timeline["scenes"]}
    print("Timeline:", {k: round(v["duration"], 2) for k, v in sc.items()}, "total", timeline["total"])

    def cue_start(scene_id: str, idx: int) -> float:
        return sc[scene_id]["cues"][idx]["start"] - sc[scene_id]["start"]

    encoded: list[Path] = []

    # 静态/图文场景
    still_defs = {
        "00-title": [
            ("00a-title.png", 0.0, cue_start("00-title", 1) - 0.1),
            ("00b-field.png", cue_start("00-title", 1) - 0.1, sc["00-title"]["duration"]),
        ],
        "06-ai": [
            ("06a-workspace.png", 0.0, cue_start("06-ai", 1) - 0.16),
            ("06b-ai-full.png", cue_start("06-ai", 1) - 0.16, cue_start("06-ai", 2) - 0.16),
            ("06c-ai-detail.png", cue_start("06-ai", 2) - 0.16, cue_start("06-ai", 5) - 0.16),
            ("06d-card.png", cue_start("06-ai", 5) - 0.16, sc["06-ai"]["duration"]),
        ],
        "07-engineering": [
            ("07a-architecture.png", 0.0, cue_start("07-engineering", 3) - 0.12),
            ("07b-testing.png", cue_start("07-engineering", 3) - 0.12, sc["07-engineering"]["duration"]),
        ],
        "08-ending": [("08-ending.png", 0.0, sc["08-ending"]["duration"])],
    }
    live_ids = ["01-device", "02-audio", "03-offline", "04-reading", "05-conflict"]

    for scene in timeline["scenes"]:
        sid = scene["id"]
        dur = scene["duration"]
        if sid in still_defs:
            dst = encode_stills(sid, still_defs[sid])
        elif sid in live_ids:
            dst = encode_live(sid, dur)
        else:
            raise RuntimeError(f"no visual definition for {sid}")
        encoded.append(dst)
        print("encoded", sid, dur)

    concat_file = BUILD / "scenes-video.txt"
    concat_file.write_text("ffconcat version 1.0\n" + "\n".join(f"file '{p.as_posix()}'" for p in encoded) + "\n", encoding="utf-8")
    silent = BUILD / "silent.mp4"
    run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(silent)])

    final = OUT / "继续-初赛演示视频.mp4"
    total = timeline["total"]
    vf = (
        f"fade=t=in:st=0:d=0.5:color=0xf7f6f1,"
        f"fade=t=out:st={total - 0.8:.3f}:d=0.8:color=0xf7f6f1,"
        "ass=narration.ass"
    )
    run([
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", str(silent), "-i", str(BUILD / "narration.wav"),
        "-vf", vf, "-af", "aresample=48000,pan=stereo|c0=c0|c1=c0,loudnorm=I=-16:TP=-1.5:LRA=7",
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", str(FPS),
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest", "-movflags", "+faststart", str(final),
    ], cwd=BUILD)
    print("FINAL", final, final.stat().st_size)


if __name__ == "__main__":
    main()
