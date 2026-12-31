# Phone alerts with ntfy

[ntfy](https://ntfy.sh) is a free app that turns simple messages into phone notifications. You do not need an account. The extension sends each spike to a "topic", and your phone listens to that topic.

## Set it up

1. Install **ntfy** on your phone from [Google Play](https://play.google.com/store/apps/details?id=io.heckel.ntfy), [F-Droid](https://f-droid.org/packages/io.heckel.ntfy/) or the [App Store](https://apps.apple.com/app/ntfy/id1625396347).
2. In the extension, open **Settings → Phone alerts**, turn on **Send alerts to my phone** and copy the topic. It starts with `vs-spikes-` and is created for you.
3. In the ntfy app, tap **+**, type the topic exactly as shown and subscribe. Keep the default server, `ntfy.sh`.
4. In the extension, press **Send a test alert**. "VS test ✅" should arrive on your phone.

## What you get

| Message | When | Tap opens |
|---|---|---|
| Moment | Chat goes wild on a tracked channel | The clip, the VOD moment or the stream |
| Daily report | Once a day, 23:00 by default | The best moment of the day |
| Twitch disconnected | Your Twitch login expired | – |

Clips take up to a minute to process, so an alert with a clip arrives a little after the moment.

## Use it as a team

1. Put the **same topic** in everyone's extension and phone.
2. Turn on **Team mode** in every extension.

Each moment is then clipped once and sent once.

## Keep the topic private

There is no password. Anyone who knows the topic name can read your alerts and send messages to it. Do not show it in screenshots or streams. If it leaks, type a new hard-to-guess name in Settings and subscribe to that one.

## Nothing arrives?

- **Chrome must be running.** Alerts stop when the computer is off or asleep.
- Check that the topic matches letter for letter.
- Allow notifications for ntfy in the phone settings.
- **Android, alerts come late:** turn on **Instant delivery** for the topic in the ntfy app and turn off battery saving for ntfy.
- **The test works but spikes do not arrive:** open the **Live** tab and check that channels are listed. "learning chat speed" lasts about a minute.
