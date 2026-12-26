<div align="center">

# Potok

**Move playlists between Spotify and YouTube Music. Import Apple Music links and keep a CSV backup.**

[![Release](https://img.shields.io/badge/Potok-v1.4.1-bda8ff?style=for-the-badge)](https://github.com/KirilsCode/potok-local/releases/tag/v1.4.1)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-242430?style=for-the-badge&logo=apple)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Mac-arm64.zip)
[![Windows](https://img.shields.io/badge/Windows-x64-2266bb?style=for-the-badge)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Windows-x64.zip)
[![Chrome](https://img.shields.io/badge/Chrome-Extension-24765b?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/KirilsCode/potok-local/releases/download/v1.4.1/Potok-Chrome.zip)

[Русский](README.md)　·　[Website](https://kirilscode.github.io/potok-local/en/)　·　[Quick start](https://kirilscode.github.io/potok-local/en/install.html)　·　[Privacy & limitations](https://kirilscode.github.io/potok-local/en/limitations.html)

</div>

> **1.5.0 · Source update**
> Start with Spotify, YouTube Music, Apple Music or CSV. Resume a saved review from History. Potok checks track IDs after writing and keeps local transfer reports with each draft for 14 days. Reports contain track names and playlist IDs. Check them before sharing. Downloads below are for 1.4.1.

> **[What’s new · 1.4.1](https://github.com/KirilsCode/potok-local/releases/tag/v1.4.1)**
> Potok Engine checks playlist counts while reading and verifies tracks after writing. Reports show the outcome for each playlist entry. CSV preserves track positions, Apple Music IDs and availability. Open Accounts to run connection diagnostics.

**Automatic extension updates**

In the desktop app, choose Potok → Show Chrome extension folder. Open chrome://extensions, enable Developer mode and select that folder with Load unpacked. If switching folders, disable the old copy and pair once. Future app updates replace these files on launch. Standalone ZIPs require manual updates. Keep Developer mode on. If Chrome disables the extension, enable Developer mode and reload the extension.

[Setup guide](https://kirilscode.github.io/potok-local/en/chrome.html)

![Transfer from Spotify to YouTube Music in demo mode](docs/en/transfer.png)

| CSV import and export | Sync |
| --- | --- |
| [![Working with CSV](docs/en/csv.png)](docs/en/csv.png) | [![Setting up links](docs/en/sync.png)](docs/en/sync.png) |

## Download

Open Releases and download Potok-Mac-arm64.zip for Mac with Apple Silicon or Potok-Windows-x64.zip for Windows x64. Unpack the entire archive. On Mac open Potok.app, on Windows — Potok.exe from the unpacked folder.

Builds are signed to run locally on Mac. There is no public signature or notarization. The Windows build has been checked for archive integrity; running on Windows requires a separate check.

## Connect your accounts

[YouTube Music · add session](https://kirilscode.github.io/potok-local/en/youtube.html#session) · [Import from Chrome](https://kirilscode.github.io/potok-local/en/youtube.html#once) · [Spotify Free and Premium](https://kirilscode.github.io/potok-local/en/free.html)

[![Window for connecting music services](docs/en/accounts.png)](https://kirilscode.github.io/potok-local/en/youtube.html)

| [Installing a Chrome extension](https://kirilscode.github.io/potok-local/en/chrome.html) | [Spotify Free](https://kirilscode.github.io/potok-local/en/free.html) | [Spotify Premium](https://kirilscode.github.io/potok-local/en/premium.html) |
| --- | --- | --- |
| ![Folder selection](docs/en/install-folder.png) | ![Connection with extension](docs/en/free-code.png) | ![Where to find Client ID](docs/en/client-id.png) |
| How to unpack the archive and load the folder | How to link an account to Potok | How to create an application and set up login |

<details>
<summary>How to Add a YouTube Music Session in Chrome</summary>

[Five steps with diagrams for macOS and Windows](https://kirilscode.github.io/potok-local/en/youtube.html#session)

| 1. Open Network | 2. Enter browse |
| --- | --- |
| ![Network](docs/en/chrome-1.png) | ![Filter](docs/en/chrome-2.png) |
| **3. Check status 200** | **4. Select copy format** |
| ![Status](docs/en/chrome-3.png) | ![Menu Copy](docs/en/chrome-4.png) |

**5.** Confirm the connection in the local application. The request contains login information. Don't send it to anyone.

![Session field](docs/en/manual.png)

</details>

## Features

- Source and destination selection, CSV export and import.
- Find matches, compare versions, manually select and skip.
- History, progress and continuation of the transfer.
- Sync Spotify and YouTube Music on a schedule while the app is running.
- Read public Apple Music playlists via link without subscribing.

## Spotify Premium

Under Accounts, select Spotify Premium. For your own application in Development Mode Need Premium from the owner. Details in [instructions](https://kirilscode.github.io/potok-local/en/free.html) and [Spotify documentation](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security).

1. Create a Web API application in [Spotify Dashboard](https://developer.spotify.com/dashboard). Save the Redirect URI `http://127.0.0.1:4317/auth/spotify/callback`.
2. Enter Client ID in the “Potok” and confirm access in the browser. Client Secret not required.
3. Go to Menu → CSV Import and Export, select Spotify and your playlist. Click "Download CSV". To transfer from a file, select CSV in the Import section, specify the destination and check for matches.

The CSV contains metadata and links. Due to regional restrictions, deletion, local files or license changes, individual tracks may be missing. For incomplete YouTube Music export, check the counter before downloading. Premium integration tested to simulate API responses, subscription testing still to come.

## Requirements

Spotify Free requires Chrome and an extension from the folder spotify-browser. Open the application menu, show the extension folder and download it via chrome://extensions in developer mode. In accounts, get the connection code and enter it in the extension.

YouTube Music requires a Chrome login and session through the Accounts menu. Step-by-step instructions are available in the “Help” section. Google API connection is available when setting up your own OAuth keys in .env by example .env.example.

Sessions and history are stored locally in the profile Potok. The application accesses music platforms for reading, searching and recording. Do not share profile and session files with other people.

## Limitations

Browser integrations use platform interfaces that may change. Recording availability may vary by account and region. If the match is ambiguous, verification is required. If the service is not available, save the CSV and continue later. Potok does not download audio files.

## Development

Needed Node.js 22+ and Python 3.13 for assembly. Run from source via npm start, tests through npm test. Packaging instructions are in desktop/README.md. To start Python-modules from source, install dependencies in separate environments according to the instructions in the application and set POTOK_APPLE_PYTHON and POTOK_YTMUSIC_PYTHON.

Before publishing your changes, check that .env, .data, CSV and history were not committed.
