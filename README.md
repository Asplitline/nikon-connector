# Nikon Connector

An iOS and Android app for picking the shots worth keeping while they are still
on the camera. Connect a Nikon Z6III over Wi-Fi or a cable, swipe through the
card, rate, and save only what you picked to your phone.

Built with [Native Shell](https://nsh.dev) (NSH) 0.10: the app is written in TSX
and rendered through each platform's own views, with two small Rust extensions
for the camera protocol and the system features TSX cannot reach.

## Features

- **Connect** over the camera's own Wi-Fi or a USB cable. The app remembers the
  camera and reconnects when you come back.
- **Browse** the whole card without importing it. RAW and JPEG of one shot are
  one photo, grouped by day, with filters and sorting.
- **Pick** full screen: swipe, zoom to check focus, rate 0–5 stars, pick or
  reject, read the shooting settings, write a comment.
- **Save** picks to the system photo library, as JPEG, RAW or both. Transfers
  queue, resume after a dropped connection, and can be shared from the app.
- **Keep going offline.** Photos you have seen stay browsable; ratings made away
  from the camera are written back when it reconnects.
- **Shoot remotely** with live view, tap to focus, exposure control and shutter.
- **Review the shoot** by lens, focal length, aperture, shutter speed and ISO.
- **Use a hardware keyboard** while picking: arrow keys change photos, Return
  zooms, Space hides the controls, Tab reaches the ratings.

The app never deletes anything from the card.

## Status

Not released yet. The main flows have been run on the iOS simulator and the
Android emulator against a simulated camera. Nothing has been verified on a real
Z6III: [TODO.md](TODO.md) lists what is left before a store release, and
[docs/architecture.md](docs/architecture.md) the camera behavior still assumed.

## Development

You need the [`nsh` CLI](https://nsh.dev) 0.10.1 and Rust. iOS needs Xcode;
Android needs the SDK with `platforms;android-35`, build-tools and an NDK
(`sdkmanager "platforms;android-35" "ndk;27.3.13750724"`).

```bash
rustup target add aarch64-apple-ios-sim aarch64-linux-android

nsh run --target ios        # iOS simulator, with live reload
nsh run --target android    # Android emulator or device
nsh check                   # types, copy keys, theme classes
nsh test                    # app tests, headless
```

The first run compiles the app's own native host and takes several minutes.

To build installable packages, see [docs/release.md](docs/release.md).

No camera at hand? Open the sample photos from the empty state, or run a
simulated camera on your computer and point the app at it
(Camera → Advanced → Camera address):

```bash
cargo run --manifest-path ext/nikon-link/Cargo.toml --example fake-camera -- \
  --photos ~/Pictures/samples --count 240
```

## Layout

| Path | What it holds |
| --- | --- |
| `src/` | The app, in TSX: one folder per feature, plus `domain`, `ui` and `theme` |
| `ext/nikon-link/` | Nikon camera sessions over PTP/IP and USB: listing, previews, resumable downloads, rating write-back, live view |
| `ext/device-kit/` | Photo library, keep-awake, USB channels, Wi-Fi binding |
| `locales/` | Chinese and English copy |
| `DESIGN.md` | Features, screens, tokens and motion for both platforms |
| `docs/` | Architecture, conventions, product direction, release steps, Z6III protocol research |

Sample photos are credited in [assets/demo/CREDITS.md](assets/demo/CREDITS.md).
The macOS desktop version lives in the history up to `v0.1.7`.
