#!/usr/bin/env python3
"""Measure stream clips so Claude can pick the ones with the best potential.

Made by A.Gorevs - MIT License

Input (any mix): a CSV exported from Twitch Chat Spike Tracker for Clips, clip links, video files, folders.
    python analyze_clips.py vs-spikes-2026-12-31.csv --top 10
    python analyze_clips.py clips/ "https://clips.twitch.tv/SomeClip"

Output folder (default clip-reports/<date time>/):
    analysis.json      chat signal, views and audio/video measurements per clip
    sheets/NN.jpg      8 frames per clip, left to right, top to bottom
    clips/             downloaded clips

Needs ffmpeg + ffprobe, and yt-dlp for links. No Python packages required.
"""
import argparse
import csv
import json
import math
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

VIDEO_EXT = {".mp4", ".mov", ".mkv", ".webm", ".m4v"}
HOSTS = ("twitch.tv", "kick.com", "youtube.com", "youtu.be", "tiktok.com")


def run(cmd, timeout=300):
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def num(value, default=0.0):
    try:
        x = float(value)
        return x if math.isfinite(x) else default
    except (TypeError, ValueError):
        return default


def allowed_url(url):
    p = urlparse(url)
    host = (p.hostname or "").lower()
    return p.scheme == "https" and any(host == h or host.endswith("." + h) for h in HOSTS)


def chat_signal(row):
    """0-100: how strongly chat reacted. Used only to decide which clips to look at first."""
    ratio = min(num(row.get("ratio")), 10) / 10
    speed = min(math.log10(max(num(row.get("perMin")), 1)) / 3.5, 1)
    asked = 1 if str(row.get("clipAsk")).lower() == "true" else 0
    return round(100 * (0.5 * ratio + 0.25 * speed + 0.25 * asked))


def read_csv(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    clips, no_clip = [], []
    for r in rows:
        item = {"source": "csv", "url": r.get("clipUrl") or "", "chat_signal": chat_signal(r),
                "chat": {k: r.get(k) for k in ("time", "channel", "type", "clipAsk", "perMin", "ratio", "streamTime")}}
        if item["url"] and allowed_url(item["url"]):
            clips.append(item)
        else:
            vod = r.get("vodUrl") or ""
            no_clip.append({"vod_url": vod if allowed_url(vod) else "", "reason": r.get("clipStatus"),
                            "chat_signal": item["chat_signal"], "chat": item["chat"]})
    return clips, no_clip


def collect(inputs):
    clips, no_clip = [], []
    for raw in inputs:
        if re.match(r"https?://", raw):
            if allowed_url(raw):
                clips.append({"source": "link", "url": raw})
            else:
                print(f"skipped (site not supported): {raw}", file=sys.stderr)
            continue
        p = Path(raw)
        if p.is_dir():
            clips += [{"source": "file", "file": str(f)} for f in sorted(p.iterdir()) if f.suffix.lower() in VIDEO_EXT]
        elif p.suffix.lower() == ".csv" and p.is_file():
            c, n = read_csv(p)
            clips += c
            no_clip += n
        elif p.suffix.lower() in VIDEO_EXT and p.is_file():
            clips.append({"source": "file", "file": str(p)})
        else:
            print(f"skipped (not found or not a video/CSV): {raw}", file=sys.stderr)
    seen, unique = set(), []
    for c in sorted(clips, key=lambda c: -c.get("chat_signal", 101)):  # hand-picked clips first
        key = c.get("url") or str(Path(c["file"]).resolve())
        if key not in seen:
            seen.add(key)
            unique.append(c)
    no_clip.sort(key=lambda c: -c["chat_signal"])
    return unique, no_clip


def download(clip, folder, index):
    r = run(["yt-dlp", "--no-warnings", "--no-playlist", "--no-simulate", "-J", "-f", "best[height<=1080]/best",
             "-o", str(folder / f"{index:02d}.%(ext)s"), "--", clip["url"]], timeout=600)
    files = [f for f in folder.glob(f"{index:02d}.*") if f.suffix.lower() in VIDEO_EXT]
    if not files:
        lines = r.stderr.strip().splitlines()
        raise RuntimeError("download failed: " + (lines[-1] if lines else "unknown reason"))
    clip["file"] = str(files[0])
    try:
        info = json.loads(r.stdout)
        clip.update(title=info.get("title"), streamer=info.get("channel") or info.get("uploader"),
                    views=info.get("view_count"), game=", ".join(info.get("categories") or []) or None)
        if info.get("timestamp") and info.get("view_count") is not None:
            hours = max((datetime.now().timestamp() - info["timestamp"]) / 3600, 0.25)
            clip["views_per_hour"] = round(info["view_count"] / hours, 1)
    except ValueError:
        pass


def loudness(path):
    """Loudness (dB) for each second of the clip."""
    r = run(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-vn", "-af",
             "aresample=16000,asetnsamples=n=16000:p=0,astats=metadata=1:reset=1,"
             "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"])
    values = re.findall(r"RMS_level=(\S+)", r.stdout)
    return [max(num(v, -90.0), -90.0) for v in values]


def scene_cuts(path):
    r = run(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-an", "-vf",
             "scale=320:-2,select='gt(scene,0.3)',metadata=print:file=-", "-f", "null", "-"])
    return [round(float(t), 1) for t in re.findall(r"pts_time:([\d.]+)", r.stdout)]


def contact_sheet(path, times, out):
    """8 frames in a 4x2 grid. The first 3 cover the opening, because that decides if people keep watching."""
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"]
    for t in times:
        cmd += ["-ss", f"{t:.2f}", "-i", path]
    n = len(times)
    chain = "".join(f"[{i}:v]trim=end_frame=1,scale=480:480:force_original_aspect_ratio=decrease,"
                    f"pad=480:480:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[f{i}];" for i in range(n))
    layout = "|".join(f"{(i % 4) * 480}_{(i // 4) * 480}" for i in range(n))
    chain += "".join(f"[f{i}]" for i in range(n)) + f"xstack=inputs={n}:layout={layout}[o]"
    r = run(cmd + ["-filter_complex", chain, "-map", "[o]", "-frames:v", "1", "-q:v", "3", str(out)])
    if r.returncode or not out.exists():
        raise RuntimeError("could not read frames: " + r.stderr.strip()[-200:])


def measure(clip, sheets, index):
    path = str(Path(clip["file"]).resolve())
    r = run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", path])
    try:
        probe = json.loads(r.stdout or "{}")
    except ValueError:
        probe = {}
    duration = num(probe.get("format", {}).get("duration"))
    video = next((s for s in probe.get("streams", []) if s.get("codec_type") == "video"), None)
    if not duration or not video:
        raise RuntimeError("not a readable video")
    m = {"duration_sec": round(duration, 1), "size": f'{video["width"]}x{video["height"]}'}
    peak = duration / 2
    levels = loudness(path)[: max(math.ceil(duration - 0.2), 1)]
    if levels and max(levels) > -60:
        middle = sorted(levels)[len(levels) // 2]
        top = max(range(len(levels)), key=levels.__getitem__)
        peak = min(top + 0.5, duration)
        m.update(loudest_second=top, peak_above_typical_db=round(levels[top] - middle, 1),
                 opening_vs_typical_db=round(sum(levels[:2]) / len(levels[:2]) - middle, 1),
                 quiet_seconds=sum(v < middle - 15 for v in levels), loudness_per_second_db=[round(v) for v in levels])
    else:
        m["audio"] = "silent or no audio track"
    m["scene_cuts_sec"] = scene_cuts(path)
    end = max(duration - 0.3, 0)
    times = [0, 1, 2.5, duration * 0.3, peak - 1, peak, peak + 1, end]
    times = [min(max(t, 0), end) for t in times]
    times = times[:3] + sorted(times[3:])
    contact_sheet(path, times, sheets / f"{index:02d}.jpg")
    m["sheet"], m["sheet_times_sec"] = f"sheets/{index:02d}.jpg", [round(t, 1) for t in times]
    clip["measured"] = m


def main():
    ap = argparse.ArgumentParser(description="Measure clips for the best-clips skill")
    ap.add_argument("inputs", nargs="+", help="tracker CSV, clip links, video files or folders")
    ap.add_argument("--top", type=int, default=10, help="how many clips to analyze (default 10)")
    ap.add_argument("--out", help="output folder")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):  # Windows consoles cannot print every character
        stream.reconfigure(errors="replace")

    clips, no_clip = collect(a.inputs)
    chosen, skipped = clips[: max(a.top, 1)], clips[max(a.top, 1):]
    need = ["ffmpeg", "ffprobe"] + (["yt-dlp"] if any(c.get("url") for c in chosen) else [])
    missing = [t for t in need if not shutil.which(t)]
    if missing:
        sys.exit("Missing tools: " + ", ".join(missing) + ". See the README for install commands.")
    if not chosen and not no_clip:
        sys.exit("No clips found in the input.")

    out = Path(a.out or Path("clip-reports") / datetime.now().strftime("%Y-%m-%d_%H%M%S"))
    (out / "clips").mkdir(parents=True, exist_ok=True)
    (out / "sheets").mkdir(exist_ok=True)
    for i, c in enumerate(chosen, 1):
        c["id"] = i
        print(f"{i}/{len(chosen)} {c.get('url') or c['file']}")
        try:
            if "file" not in c:
                download(c, out / "clips", i)
            measure(c, out / "sheets", i)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            c["error"] = str(e)[:300]
            print("   " + c["error"])
    result = {"analyzed": chosen, "not_analyzed_over_limit": len(skipped), "spikes_without_clip": no_clip[:10]}
    (out / "analysis.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    ok = sum("measured" in c for c in chosen)
    print(f"\nDone: {ok} of {len(chosen)} clips measured, {len(skipped)} over the limit.\n{out / 'analysis.json'}")


if __name__ == "__main__":
    main()
