# Let Claude edit your clips

This is the setup behind the VS Daily edits: facecam on top, gameplay below, animated captions and a hook line. Claude Code does the editing on your computer. You choose the moment and approve the result.

The commands are for Windows PowerShell. On macOS, use `brew install git node python ffmpeg yt-dlp`.

## What you need

| Tool | What it does | Needed? |
|---|---|---|
| [Claude Code](https://claude.com/claude-code) | Runs the tools and builds the edit | Yes |
| [ffmpeg](https://ffmpeg.org) | Cuts, crops, sound, final video | Yes |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Downloads clips from links | Yes |
| [Node.js 22+](https://nodejs.org) | Runs HyperFrames | Yes |
| [HyperFrames](https://github.com/heygen-com/hyperframes) | Animated captions, hooks and stickers | Yes |
| [Python 3.12](https://www.python.org) | Runs the scripts | Yes |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | Turns speech into timed captions | Yes, for captions |
| NVIDIA graphics card | Makes transcription much faster | No |
| [Piper](https://github.com/OHF-Voice/piper1-gpl) | Free computer voice | No |
| OpenCV | Tracks objects for effects, such as a clip playing inside a phone | No |

Claude Code needs a paid Claude plan or API credit. The other tools are free to install.

## 1. Install the programs

```
winget install Git.Git
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.12
winget install Gyan.FFmpeg
winget install yt-dlp.yt-dlp
```

Close PowerShell, open it again and check:

```
node --version
py -3.12 --version
ffmpeg -version
yt-dlp --version
```

## 2. Make a work folder

Keep it separate from this repository, so your videos never end up on GitHub.

```
mkdir ~\clips
cd ~\clips
mkdir input, output, projects, scripts, assets
```

## 3. Add HyperFrames and speech to text

```
npx skills add heygen-com/hyperframes
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install faster-whisper
```

In the HyperFrames menu, choose **Core Skills** and Claude Code.

Optional extras:

```
# Faster transcription on an NVIDIA card
.venv\Scripts\python.exe -m pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"

# Computer voice and object tracking
.venv\Scripts\python.exe -m pip install piper-tts opencv-python-headless
```

## 4. Add the clip picker

Copy `.claude/skills/best-clips` from this repository to `clips\.claude\skills\best-clips`.

## 5. Tell Claude how you work

Save this as `CLAUDE.md` in the work folder and change it to fit your channel. Claude reads it at the start of every session.

```markdown
# My clip channel

Goal: vertical clips for TikTok, Shorts and Reels.

## Tools
- yt-dlp downloads, ffmpeg cuts, HyperFrames makes captions and hooks
- Python: .venv\Scripts\python.exe (faster-whisper for transcripts)

## Folders
- input = source clips, never change them
- projects = one folder per edit
- output = finished videos

## Style
- 1080x1920, 60 fps, 15-60 seconds, loudness about -14 LUFS
- Facecam on top (1/3), gameplay below (2/3), hook text between them
- Captions word by word, one key word in color
- Open in the middle of the action. The hook teases and never spoils the ending

## Rules
- Agree on the moment and the hook with me before editing
- Show me a few frames before the final render
- Never post anything
- Write down what worked under "Results"

## Results
```

## 6. Make your first edit

Start `claude` in the work folder and go step by step:

1. `/best-clips vs-spikes-2026-12-31.csv`
2. "Take number 1. Transcribe it, then suggest a cut and three hooks."
3. "Use hook 2. Make the split-screen edit with captions and show me frames first."
4. "Looks good. Render it to output."

When you like a result, say: "Save this style as a reusable template and script." The next edit will be faster and look the same. Every streamer has a different layout, so ask Claude to check the facecam position for each new one.

## If something breaks

- **"not recognized as a command":** close and reopen PowerShell after installing.
- **Captions spell names wrong:** give Claude the streamer and game names before it transcribes.
- **The graphics card is not used on Windows:** ask Claude to add the NVIDIA folders from `.venv` to the DLL path. Transcription also works on the processor, only slower.

## Before you post

Check that the streamer allows clipping, credit them, and use music and sounds you are allowed to use.
