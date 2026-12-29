<p align="center"><img src="src/system/logo/pharos-logo.svg" width="112" alt="PharOS logo"></p>
<h1 align="center">PharOS</h1>
<p align="center">A Linux desktop system with Mac habits and its own look: purple glass and a gold lighthouse.</p>
<p align="center"><img src="docs/images/lighthouse.jpg" alt="Artwork of the PharOS login screen: a lighthouse at dusk"></p>

PharOS is an operating system you install from its own disc. The layout, the shortcuts and the small behaviours follow macOS; the artwork, icons and colours are its own. Underneath is Fedora Linux with GNOME, which keeps delivering drivers, security fixes and apps; PharOS shows and installs all of it in one place, Software Update.

The name comes from the Pharos, the lighthouse of Alexandria.

## What you get

- **Dock** with Files at the left end, autohide, optional magnification, bouncing icons, Downloads and Trash. It can sit at the bottom, left or right.
- **Menu bar** with menus for the app in front, separate network, sound, battery and control center items, and notifications with a small calendar behind the clock.
- **Control center** with round switches and cards: network, Bluetooth, what is playing, brightness, sound. The A beside the brightness lets the screen follow the light around the computer; what is set by hand stays until that light clearly changes. **Edit Controls** moves, resizes, removes and adds them, also to and from the menu bar, where each has its own sign and menu, from DPI Bypass and the sound mixer to low power mode and accessibility. While an app uses the microphone or the camera, a thin line at the top tells which one and can quit it.
- **Sound mixer** in the menu bar: volume and microphone of every app from 0 to 300%, each with an output and input device of its own. Settings > Sound also has the order in which devices take over.
- **Settings and Files** in the order and layout Mac users know. The apps are GNOME's own; a small library rearranges them when they start.
- **Shortcuts** listed and changeable in Settings > Keyboard.
- **Search** (<kbd>Cmd</kbd> <kbd>Space</kbd>) for apps, settings, files and quick sums.
- **Apps panel** with a search field, separate from the GNOME overview.
- **Desktop files** with previews, sorting, drag and drop and renaming in place.
- **Genie effect** when windows are minimised into the dock and come back.
- **Glass** drawn by a shader: live blur, refraction at the rim and a soft shadow, in dark and light.
- **Mac keys**: a small daemon makes <kbd>Cmd</kbd>, <kbd>Option</kbd> and <kbd>Control</kbd> act the way Mac hands expect.
- **Replay Buffer** in Settings, off until you turn it on: keeps the last minutes of the screen and the sound, and a shortcut makes a clip of them. A sign stands in the menu bar only while it records, and nothing is left behind when it stops.
- **Video Editor** for the clips: split, delete, join, trim, effects, and the sound of the system and the microphone on rows of their own.
- **Screen Privacy** in Settings: chosen apps are blurred, pixelated, black or missing in recordings, screenshots and shared screens, and their sound is left out; so are all notifications or those of chosen apps. Your own screen stays as it is. (Old X11 apps can still look at each other's windows.)
- **PharOS Connect** in Settings, off until you turn it on: one mouse, one keyboard and one clipboard for computers that stand side by side, with PharOS or with Lighthouse on a Mac. Push the pointer through the edge of the screen and it goes on at the other one; files can be dragged across. Their speakers and microphones can be used on each other as well, and on PharOS also their cameras, with a switch for each.
- **Fingerprint** on computers with a reader: offered at the first login, or later in Settings, at your account. While a finger is added its own print is drawn, with what is still missing, and afterwards every part of it is tried. After the first login, which wants the password, it unlocks the screen and answers wherever a password is asked for. Touch ID of Macs with a T2 chip works too.
- **DPI Bypass** in Settings > Network, off until you turn it on: opens sites that a provider blocks by looking into connections, for the whole computer or single apps, with encrypted DNS.
- **Quiet fans** on Macs with a T2 chip: they follow the heat of processor, graphics card, heat sink, case and every other part with a sensor, in small steps. Each part can be kept colder than usual, never warmer. The speed can also be set by hand, with a red line that shows what the heat asks for.
- **Pace**: before a computer gets so hot that its processor or firmware slows it down, PharOS saves power where it is hardly noticed, and lets go again once it has cooled down.
- **Heat map** of the inside of the computer, every part in its place from green to red, on models whose inside is known; elsewhere the temperatures as a list.
- **Software Update** in Settings > General: new versions of PharOS and of the system underneath, checked and installed together.
- **Boot, login and lock screens**: the name, standing still, until everything is loaded, then the lighthouse, whose beam opens the finished desktop.
- **Matching parts**: icon theme, GTK 3 and 4 styles, Firefox style and terminal palette.

<p align="center"><img src="docs/images/icons.png" alt="Twelve icons from the PharOS icon theme"></p>

| Dark wallpaper | Light wallpaper |
| --- | --- |
| ![Dark wallpaper](docs/images/wallpaper-dark.jpg) | ![Light wallpaper](docs/images/wallpaper-light.jpg) |

## Status

This is a personal project at an early stage.

- PharOS stands on **Fedora 45 with GNOME 51**.
- It has been used on one setup: an aarch64 virtual machine in UTM on an Apple silicon Mac. A key daemon for x86_64 is included, but PharOS has **not been tested on real hardware**.
- The interface is in English, Arabic, Chinese (simplified and traditional), Czech, Danish, Dutch, Finnish, French, German, Greek, Hungarian, Italian, Japanese, Korean, Norwegian, Polish, Portuguese (Brazil and Portugal), Russian, Spanish, Swedish, Turkish and Ukrainian. Only English and Turkish have been in daily use; corrections to the others are welcome.
- A desktop file dropped on a window of Files goes into the folder shown there; dropped on another app it opens in that app. It cannot be dropped at a particular place inside a window, such as an upload field.

> [!WARNING]
> Installing PharOS on a whole disk erases everything on it. Back up first, and try PharOS from the USB drive before you install it.

## Install

1. Download the disc for your computer from the [latest release](https://github.com/8ur4k/PharOS/releases/latest) (they appear there about half an hour after the release itself):

   | Computer | File |
   | --- | --- |
   | PC or Mac with an Intel or AMD processor | `PharOS-…-x86_64.iso` |
   | Intel Mac with a T2 chip (2018 to 2020) | `PharOS-…-x86_64-T2-Mac.iso` |
   | Virtual machine on a Mac with Apple silicon | `PharOS-…-aarch64.iso` |

2. Write it to a USB drive of 4 GB or more, for example with [balenaEtcher](https://etcher.balena.io). This erases the drive. A virtual machine takes the file as it is.
3. Start the computer from the drive. On a PC press the key of its start menu right after switching it on (<kbd>Esc</kbd> on ASUS laptops, often <kbd>F12</kbd> elsewhere) and choose the drive; if the screen stays black, start again and take *Troubleshooting*, *basic graphics mode*. On a Mac hold <kbd>Option</kbd> while it starts and choose **EFI Boot**; a Mac with a T2 chip first needs *No Security* and *Allow booting from external media* in [Startup Security Utility](https://support.apple.com/102522).
4. Look around, then open **Install PharOS**.

The disc has a browser and the everyday apps. An office suite would not fit; LibreOffice is one click away in **Software**.

On a T2 Mac the Wi-Fi firmware belongs to Apple and is not on the disc. PharOS takes it from macOS when it starts from the USB drive, so do not erase macOS beforehand. If macOS is gone already, see the [t2linux guide](https://wiki.t2linux.org/guides/wifi-bluetooth/).

### Update

A notification tells you when something is new; **Settings > General > Software Update** installs it. PharOS itself comes from this page: only releases signed with the [PharOS key](src/system/update/signers) and newer than the installed version are accepted. The packages underneath come from Fedora and are installed at the next start.

## Build

The build runs on Linux and macOS. It needs `bash`, Node.js (`npx sass`), gettext (`msgfmt`), Python 3 with the `ziglang` package, `glib-compile-schemas` and, on Linux, `genisoimage`.

```bash
bash build.sh
```

This checks the translations and generates the stylesheets, key daemon and app library inside `src/`. Do not edit those generated files by hand. With a file name it also writes the small disc that updates an installed PharOS.

The installation discs are made by GitHub for every release and added to it ([`iso.yml`](.github/workflows/iso.yml)), or on Fedora with `kiwi-cli`, `kiwi-systemdeps` and `distribution-gpg-keys`:

```bash
sudo bash iso/build.sh PC out
```

The version is in `src/version`. `release.sh` signs and publishes a release. A fork needs its own key in `src/system/update/signers` and its own address in `src/apps/update.js`.

## Layout

| Path | Contents |
| --- | --- |
| `iso/` | Recipe of the installation discs |
| `src/` | PharOS itself, exactly what goes on the discs |
| `src/update.sh` | Puts PharOS into a new system or onto an installed one |
| `src/account` | What has to be in each home folder, checked at login |
| `src/defaults` | Settings a new account starts with |
| `src/system/update/` | Checks a release before it is installed |
| `src/desktop@pharos/` | GNOME Shell extension: dock, menu bar, search, desktop files, glass |
| `src/system/` | Login and lock screen, boot screens, key daemon, logo |
| `src/system/dpi/` | DPI Bypass, a system service |
| `src/system/connect/` | PharOS Connect, a system service |
| `src/system/replay/` | Replay Buffer and the Video Editor |
| `src/system/privacy/` | Screen Privacy, a library inside GNOME Shell |
| `src/system/apps/` | Library that rearranges Settings and Files |
| `src/firefox/`, `src/gtk-*`, `src/icons/` | Styles and icon theme |
| `scss/` | Shell styles, on top of GNOME Shell's own Sass |
| `po/` | Translations |
| `languages.py`, `shortcuts.py` | Check of all languages, list of shortcuts for Settings |
| `test/` | A small test of the key daemon |

## About the key daemon, PharOS Connect and DPI Bypass

`pharos-keys` runs as a system service and reads the keyboard so that it can translate shortcuts. It does not store, log or send keystrokes, and its service has no network access. The source is one file: [`pharos-keys.c`](src/system/keys/pharos-keys.c).

`pharos-connect` also ends by itself while PharOS Connect is off. It speaks only with computers in the local network that were accepted once, over an encrypted line (Noise XX), and types and moves the pointer only for them. Sound and the picture of the camera go straight from one computer to the other, encrypted too, through a part of it that runs in your account while computers are linked; it opens the microphone or the camera only while an app over there uses it. The source: [`pharos-connect.c`](src/system/connect/pharos-connect.c), [`share.c`](src/system/connect/share.c) and [`camera.c`](src/system/connect/camera.c).

`pharos-dpi` runs only while DPI Bypass is on or its page is open. Connections pass through it on this computer only; nothing goes to a server of ours, and what it shows as recent connections is kept in memory. DNS questions go encrypted to the provider chosen on the page. The source is one file: [`pharos-dpi.c`](src/system/dpi/pharos-dpi.c).

## License

PharOS is free software under the [GNU General Public License, version 2 or later](LICENSE). The shell styles build on [GNOME Shell Sass](scss/gnome-shell-sass/README.md), which is under the same license.

PharOS is an independent project. It is made from Fedora Linux packages, but it is not affiliated with or endorsed by Apple, Fedora, Red Hat, GNOME or Mozilla. All trademarks belong to their owners.
