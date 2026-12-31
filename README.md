# Twitch Chat Spike Tracker for Clips

A free Chrome extension that notices when a Twitch or Kick chat suddenly goes wild, plus a Claude Code command that picks the best clips from what it caught.

**Made by A.Gorevs**

| Moments | Live | Stats |
|---|---|---|
| ![Moments tab](docs/moments.png) | ![Live tab](docs/live.png) | ![Stats tab](docs/stats.png) |

*Screenshots use demo data.*

## What it does

- **Finds moments.** Compares chat speed with what is normal for that channel, so it works for small and big chats.
- **Names the moment.** 😂 funny, 🔥 hype, 😱 shock or 💬 buzz, based on English and Russian chat slang. 📎 means chat is asking for a clip.
- **Clips on Twitch by itself.** If a clip fails, you see why, with a link to the moment in the VOD when there is one.
- **Watches top streams.** Follows the top live streams of a game with no tabs open.
- **Alerts your phone** through [ntfy](https://ntfy.sh), with a daily report.
- **Works for teams.** One moment is clipped once, not five times.
- **Picks winners.** The `/best-clips` command ranks clips by short-form potential.

| | Twitch live | Kick live | Twitch VOD |
|---|---|---|---|
| Spikes and phone alerts | ✅ | ✅ tab open | ✅ tab open |
| Works with no tab open | ✅ | – | – |
| Automatic clips | ✅ | – | – |

## Install the extension

1. Download this repository (**Code → Download ZIP**) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. Open a live stream, or click the extension icon and add a Twitch streamer in **Live**. The first minute is used to learn the normal chat speed.

On a stream page, a small graph shows the chat speed. Click it to make it small.

Keep the folder where it is: Chrome loads the extension from there.

## Turn on auto-clips (optional)

Clips are made from your own Twitch account, so you need a free Twitch app:

1. In the extension, open **Settings → Twitch clips** and copy the **OAuth Redirect URL**.
2. In the [Twitch developer console](https://dev.twitch.tv/console/apps), register an application and paste that URL as the OAuth Redirect URL.
3. Copy the app's **Client ID** into the extension. You do not need a client secret.
4. Click **Connect Twitch**.
5. Open a live stream and press **Make a test clip** to check it.
6. Turn on **Make clips automatically**.

The same connection is needed for **Watch the top streams of a game**.

## Phone alerts with ntfy (optional)

[ntfy](https://ntfy.sh) is a free notification app. No account is needed.

1. Install **ntfy** on your phone (Android or iPhone).
2. In the extension, open **Settings → Phone alerts**, turn them on and copy the topic.
3. In the app, tap **+** and subscribe to that topic.
4. Press **Send a test alert** in the extension.

Chrome must be running for alerts to arrive. For teams, late alerts and privacy, see the [phone alerts guide](docs/phone-alerts.md).

## Pick the best clips with Claude

You need [Claude Code](https://claude.com/claude-code), Python 3.9+, [ffmpeg](https://ffmpeg.org) and [yt-dlp](https://github.com/yt-dlp/yt-dlp).

```
# Windows
winget install yt-dlp.yt-dlp Gyan.FFmpeg

# macOS
brew install yt-dlp ffmpeg
```

1. In the extension, open **Moments** and click **Export CSV**.
2. Move the file into this folder and start Claude Code here.
3. Run the command:

```
/best-clips vs-spikes-2026-12-31.csv
/best-clips path/to/clips-folder --top 5
/best-clips https://clips.twitch.tv/YourClip
```

A script measures loudness, cuts and views, and takes frames from each clip. Claude looks at the frames and scores the hook, the payoff, how clear it is to a stranger, the chat reaction and how easy it is to edit. You get a ranking with cut points, hook text and risks for the top 3.

The score is a judgment, not a promise of views.

To use the command in every project, copy `.claude/skills/best-clips` to `~/.claude/skills/`.

## Let Claude edit the clips

Claude Code can also cut the clip, build the split screen and add animated captions. It needs a few free tools: ffmpeg, yt-dlp, Node.js, HyperFrames, Python and faster-whisper.

The [editing setup guide](docs/editing-setup.md) has the install commands, a ready `CLAUDE.md` and the prompts for a first edit.

## Privacy

- There is no server and no analytics. Settings, spikes and your Twitch login stay in your browser.
- The extension talks only to Twitch, Kick and ntfy.sh.
- Nothing is sent to ntfy until you turn on phone alerts, team mode or press a test button.
- ntfy topics are public to anyone who knows the name. Keep yours hard to guess.
- `/best-clips` sends clip frames and data to Claude.

## Good to know

- Too many or too few moments? Change **Settings → Sensitivity and sound**.
- Streamers own their content. Check that they allow clipping before you post.
- Twitch and Kick can change their pages. If Kick or VOD chat is not found, set your own selector in **Settings → Sensitivity and sound → Advanced**.
- This project is not affiliated with Twitch, Kick, ntfy or Anthropic.

## Support

The extension is free. If it saves you time, you can [support it on Ko-fi](https://ko-fi.com/wandererevs). Ideas and bug reports help just as much.

## Contact

Questions, ideas or business: [vsbusiness@inbox.eu](mailto:vsbusiness@inbox.eu)

## License

[MIT](LICENSE) © 2026 A.Gorevs
