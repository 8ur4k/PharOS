<p align="center"><img src="src/system/logo/pharos-logo.svg" width="112" alt="PharOS logo"></p>
<h1 align="center">PharOS</h1>
<p align="center">A Fedora GNOME desktop with Mac habits and its own look: purple glass and a gold lighthouse.</p>
<p align="center"><img src="docs/images/lighthouse.jpg" alt="Artwork of the PharOS login screen: a lighthouse at dusk"></p>

PharOS changes how an existing Fedora Workstation installation looks and behaves, from the boot screen to the desktop. The layout, the shortcuts and the small behaviours follow macOS; the artwork, icons and colours are its own. It is not a separate distribution: Fedora stays underneath and keeps delivering its updates, while PharOS brings its own from this page.

The name comes from the Pharos, the lighthouse of Alexandria.

## What you get

- **Dock** with Files at the left end, autohide, optional magnification, bouncing icons, Downloads and Trash. It can sit at the bottom, left or right.
- **Menu bar** with menus for the app in front, separate network, sound, battery and control center items, and notifications with a small calendar behind the clock.
- **Settings and Files** in the order and layout Mac users know. The apps are GNOME's own; a small library rearranges them when they start.
- **Shortcuts** listed and changeable in Settings > Keyboard.
- **Search** (<kbd>Cmd</kbd> <kbd>Space</kbd>) for apps, settings, files and quick sums.
- **Apps panel** with a search field, separate from the GNOME overview.
- **Desktop files** with previews, sorting, drag and drop and renaming in place.
- **Genie effect** when windows are minimised into the dock and come back.
- **Glass** drawn by a shader: live blur, refraction at the rim and a soft shadow, in dark and light.
- **Mac keys**: a small daemon makes <kbd>Cmd</kbd>, <kbd>Option</kbd> and <kbd>Control</kbd> act the way Mac hands expect.
- **Software Update** in Settings > General: finds new releases here, checks their signature and installs them, from the desktop down to the boot screen.
- **Boot, login and lock screens** where the lighthouse beam opens the desktop.
- **Matching parts**: icon theme, GTK 3 and 4 styles, Firefox style, terminal palette and a small password app.

<p align="center"><img src="docs/images/icons.png" alt="Twelve icons from the PharOS icon theme"></p>

| Dark wallpaper | Light wallpaper |
| --- | --- |
| ![Dark wallpaper](docs/images/wallpaper-dark.jpg) | ![Light wallpaper](docs/images/wallpaper-light.jpg) |

## Status

This is a personal project at an early stage.

- It is made for **Fedora 45 with GNOME 51**. The shell extensions declare GNOME 51 only.
- It has been used on one setup: an aarch64 virtual machine in UTM on an Apple silicon Mac. A key daemon for x86_64 is included, but PharOS has **not been tested on real hardware**.
- The interface is in English, Arabic, Chinese (simplified and traditional), Czech, Danish, Dutch, Finnish, French, German, Greek, Hungarian, Italian, Japanese, Korean, Norwegian, Polish, Portuguese (Brazil and Portugal), Russian, Spanish, Swedish, Turkish and Ukrainian. Only English and Turkish have been in daily use; corrections to the others are welcome.
- A desktop file dropped on a window of Files goes into the folder shown there; dropped on another app it opens in that app. It cannot be dropped at a particular place inside a window, such as an upload field.

> [!WARNING]
> The installer changes system files, including the boot theme, kernel arguments, login screen and OS name. It also uninstalls GNOME Tour, Fedora Media Writer and Boxes; the uninstaller brings them back. Try it in a virtual machine first, or take a snapshot before you start.

## Install

1. Download the ISO from the [latest release](https://github.com/8ur4k/PharOS/releases/latest), or build it (see below), and open it on the Fedora machine: attach it as a disc, or double-click the file in Files.
2. Right-click `install.sh` and choose **Run as a Program**.
3. Enter your password or confirm when asked. This installs the system part.
4. Restart.

The system part only runs from the read-only disc, not from a cloned folder, so that nothing can change the files on the way.

### Update

From 2.3.0 on, a notification tells you about a new release; **Settings > General > Software Update** installs it. Only releases signed with the [PharOS key](src/system/update/signers) and newer than the installed version are accepted. Every step of an update comes from the new release itself, so a release can change any part of PharOS, including the updater.

### Uninstall

Run both scripts, then restart:

```bash
/usr/local/share/pharos/uninstall-system.sh
```

```bash
~/.local/share/pharos/uninstall.sh
```

## Build

The build runs on Linux and macOS. It needs `bash`, Node.js (`npx sass`), gettext (`msgfmt`), Python 3 with the `ziglang` package, `glib-compile-schemas` and, on Linux, `genisoimage`.

```bash
bash build.sh PharOS.iso
```

This checks the translations, generates the stylesheets, key daemon, app library and checksums inside `src/`, then writes the disc. Do not edit those generated files by hand.

The version is in `src/version`. `release.sh` builds the disc, signs it and publishes the release. A fork needs its own key in `src/system/update/signers` and its own address in `src/apps/update.js`.

## Layout

| Path | Contents |
| --- | --- |
| `src/` | Exactly what goes on the disc |
| `src/install.sh` | Installer for the user part |
| `src/system/install-system.sh` | Installer for the system part, started through `pkexec` |
| `src/update.sh`, `src/system/update/` | Steps of an update, and the part that checks a release before it |
| `src/desktop@pharos/` | GNOME Shell extension: dock, menu bar, search, desktop files, glass |
| `src/system/` | Login and lock screen, boot screens, key daemon, logo |
| `src/system/apps/` | Library that rearranges Settings and Files |
| `src/firefox/`, `src/gtk-*`, `src/icons/` | Styles and icon theme |
| `scss/` | Shell styles, on top of GNOME Shell's own Sass |
| `po/` | Translations |
| `languages.py`, `shortcuts.py` | Check of all languages, list of shortcuts for Settings |
| `test/` | A small test of the key daemon |

## About the key daemon

`pharos-keys` runs as a system service and reads the keyboard so that it can translate shortcuts. It does not store, log or send keystrokes, and its service has no network access. The source is one file: [`pharos-keys.c`](src/system/keys/pharos-keys.c).

## License

PharOS is free software under the [GNU General Public License, version 2 or later](LICENSE). The shell styles build on [GNOME Shell Sass](scss/gnome-shell-sass/README.md), which is under the same license.

PharOS is an independent project. It is not affiliated with or endorsed by Apple, Fedora, Red Hat, GNOME or Mozilla. All trademarks belong to their owners.
