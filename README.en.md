[Русский](README.md)

# Potok

Local app to transfer music playlists between Spotify, YouTube Music and Apple Music.

[Download for Mac and Windows](https://github.com/KirilsCode/potok-local/releases/latest) · [Project page](https://kirilscode.github.io/potok-local/en/) · [Instructions](https://kirilscode.github.io/potok-local/en/install.html)

**[New in version 1.3.0](https://github.com/KirilsCode/potok-local/releases/tag/v1.3.0)** — open "Menu → Help" to access 11 step-by-step instructions without the Internet. Pictures can be enlarged and all steps can be opened at once.

The app and website include a complete English interface. Use the language switcher in the top bar. The selected language is saved locally.

Separately described [service restrictions, local sessions and error recovery](https://kirilscode.github.io/potok-local/en/limitations.html).

![Transfer from Spotify to YouTube Music in demo mode](docs/en/transfer.png)

| CSV import and export | Sync |
| --- | --- |
| [![Working with CSV](docs/en/csv.png)](docs/en/csv.png) | [![Setting up links](docs/en/sync.png)](docs/en/sync.png) |

## Download

Open Releases and download Potok-Mac-arm64.zip for Mac with Apple Silicon or Potok-Windows-x64.zip for Windows x64. Unpack the entire archive. On Mac open Potok.app, on Windows — Potok.exe from the unpacked folder.

Builds are signed to run locally on Mac, There is no public signature or notarization. The Windows build has been checked for archive integrity; running on Windows requires a separate check.

## Connection with screenshots

[YouTube Music · add session](https://kirilscode.github.io/potok-local/en/youtube.html#session) · [Import from Chrome](https://kirilscode.github.io/potok-local/en/youtube.html#once) · [Spotify Free and Premium](https://kirilscode.github.io/potok-local/en/free.html)

[![Window for connecting music services](docs/accounts.png)](https://kirilscode.github.io/potok-local/en/youtube.html)

| [Installing a Chrome extension](https://kirilscode.github.io/potok-local/en/chrome.html) | [Spotify Free](https://kirilscode.github.io/potok-local/en/free.html) | [Spotify Premium](https://kirilscode.github.io/potok-local/en/premium.html) |
| --- | --- | --- |
| ![Folder selection](docs/install-folder.png) | ![Connection with extension](docs/free-code.png) | ![Where to find Client ID](docs/client-id.png) |
| How to unpack the archive and download the folder | How to link an account to Potok» | How to create an application and set up login |

<details>
<summary>How to Add a YouTube Music Session in Chrome</summary>

[Five steps with diagrams for macOS and Windows](https://kirilscode.github.io/potok-local/en/youtube.html#session)

| 1. Open Network | 2. Enter browse |
| --- | --- |
| ![Network](docs/chrome-1.png) | ![Filter](docs/chrome-2.png) |
| **3. Check status 200** | **4. Select copy format** |
| ![Status](docs/chrome-3.png) | ![Menu Copy](docs/chrome-4.png) |

**5.** Confirm the connection in the local application. The request contains login information. Don't send it to anyone.

![Session field](docs/manual.png)

</details>

## Opportunities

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
