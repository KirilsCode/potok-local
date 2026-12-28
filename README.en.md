# Potok

Move playlists between Spotify and YouTube Music. Import public Apple Music playlists by link or upload a CSV.

[Русский](README.md) · [Website](https://kirilscode.github.io/potok-local/en/) · [What’s new in 1.9.8](https://github.com/KirilsCode/potok-local/releases/tag/v1.9.8)

[1.9.15 preview and release notes](https://github.com/KirilsCode/potok-local/releases/tag/preview-1.9.15)

## Install

- On an Apple Silicon Mac, download the [macOS archive](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Mac-arm64.zip), unpack it and move Potok to Applications.
- On Windows x64, download the [Windows archive](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Windows-x64.zip), extract the whole folder and run `Potok.exe`.
- For Spotify Free, set up the [Chrome extension](https://kirilscode.github.io/potok-local/en/chrome.html). The [extension ZIP](https://github.com/KirilsCode/potok-local/releases/download/v1.9.8/Potok-Chrome.zip) is available for a standalone install.

Apple has not notarized the Mac build. The Windows archive passed integrity checks. Running it on Windows still needs verification. [Installation guide](https://kirilscode.github.io/potok-local/en/install.html)

## First transfer

1. Open Menu → Demo to try Potok without signing in. For your own playlists, open Menu → Accounts.
2. In Transfer, choose a source and destination, then select Review matches.
3. Review uncertain matches, transfer your selection and check the destination playlist. For a partial result, start with Check playlist in the report.

- Connect [Spotify Free](https://kirilscode.github.io/potok-local/en/free.html), [Spotify Premium](https://kirilscode.github.io/potok-local/en/premium.html) and [YouTube Music](https://kirilscode.github.io/potok-local/en/youtube.html)
- [First transfer](https://kirilscode.github.io/potok-local/en/transfer.html) · [Apple Music](https://kirilscode.github.io/potok-local/en/apple.html) · [CSV import and export](https://kirilscode.github.io/potok-local/en/csv.html)
- [Sync](https://kirilscode.github.io/potok-local/en/sync.html) · [Frequently asked questions](https://kirilscode.github.io/potok-local/en/errors.html) · [Limits and recovery](https://kirilscode.github.io/potok-local/en/limitations.html)

Potok runs locally and transfers track information. Keep sessions and pairing codes private. The Spotify Premium integration has been tested with simulated API responses.

## Development

Use Node.js 22 or later. Run `npm start` to launch from source and `npm test` to test. Builds need Python 3.13. See [desktop/README.md](desktop/README.md) for packaging instructions.

For the Python helpers, install `requirements-apple.txt` and `requirements-youtube.txt` in separate environments. Set `POTOK_APPLE_PYTHON` and `POTOK_YTMUSIC_PYTHON` if needed. See [.env.example](.env.example) for OAuth settings. Keep `.env`, `.data` and personal CSVs out of Git.
