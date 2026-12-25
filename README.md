# ProfileDock

A local, multi-profile browser manager for macOS and Windows. No account, no cloud, no profile limit.

## Download

| System | Download |
|---|---|
| macOS 13 or later, Apple Silicon and Intel | [**Download for macOS**](https://github.com/ahmadwd/ProfileDock/releases/latest/download/ProfileDock-Installer.dmg) |
| Windows 10 or 11, 64-bit | [**Download for Windows**](https://github.com/ahmadwd/ProfileDock/releases/latest/download/ProfileDock-Setup.exe) |

Install [Google Chrome](https://www.google.com/chrome/) first. ProfileDock uses it to open profiles. The Windows version has not been tested on a real PC yet.

The installers are not signed with a paid developer certificate, so your system will probably warn you the first time. Continue only if you downloaded the file from this repository and trust it.

- **macOS:** drag ProfileDock to Applications and open it. If it is blocked, go to System Settings > Privacy & Security and click Open Anyway.
- **Windows:** in the warning, click More info, then Run anyway.

All versions and checksums are on the [Releases page](https://github.com/ahmadwd/ProfileDock/releases).

## Commands

| Command | What it does |
|---|---|
| `npm start` | Build and open the app |
| `npm test` | Run the tests against real browsers (needs internet access and an installed browser) |
| `npm run typecheck` | Check types |
| `npm run package` | Build `release/ProfileDock-darwin-arm64/ProfileDock.app` |
| `npm run dmg` | Build `release/ProfileDock-Installer.dmg` for other Macs (Apple Silicon and Intel, macOS 13 or later) |
| `npm run win` | Build `release/ProfileDock-Setup.exe` for 64-bit Windows 10 or 11. Works from a Mac |

## Where data lives

macOS: `~/Library/Application Support/ProfileDock`

Windows: `%LOCALAPPDATA%\ProfileDock`

Uninstalling leaves this folder in place.

- `db.json`: profiles, proxies and settings. **Proxy passwords and the API token are stored here as plain text**, readable only by your macOS user.
- `profiles/`: each profile's browser data. Browsers run with a fixed cookie key so profiles can be backed up and moved, which means that on macOS anyone who can read this folder can use the logins in it. Keep FileVault on.
- `backups/`: made each time a profile closes. Three are kept by default.
- `browsers/`: optional Chrome for Testing versions. Profiles use the Google Chrome installed on this Mac by default. Chrome for Testing does not update itself.

## How it works

- `src/core/browser.ts` starts Google Chrome, or Chrome for Testing if Chrome is missing, and applies each profile's settings over the DevTools protocol before pages run. Each profile gets its own Chrome data folder, separate from your personal Chrome. Closing the ProfileDock window leaves the app running in the Dock; quit it fully to load an updated build.
- Chrome is always refused this Mac's real location unless a profile's Location is "Real, ask each time". The masking script gives sites the profile's location instead.
- `src/core/inject.ts` is the masking script that runs in pages and workers.
- `src/core/proxy.ts` gives each profile a private relay for HTTP, HTTPS, SOCKS5 and SSH proxies. A profile will not open if its proxy is down. Before any site loads, ProfileDock asks the browser itself which IP and country it is using. If that is this Mac's own address, or a different country from the proxy check, the profile closes. The relay never connects directly and the browser cannot look up site names itself, so if the proxy fails while a profile is open, its pages stop loading. An extension that changes the proxy, such as a VPN, also stops pages loading. With "Never reveal the real IP" set, a profile will not open without a proxy, and its proxy cannot be changed while it is open.
- `src/core/service.ts` holds all features. The window, API, CLI and MCP server share it.

Starting a profile that uses a proxy, or that matches its timezone or location to its IP address, looks up that address with ipinfo.io (or ipwho.is as a fallback).

## macOS and Windows

- One codebase builds both. System differences are in `src/core/platform.ts`.
- Windows encrypts cookies for one user on one PC. Profile files therefore include a readable copy of the cookies, which is loaded the first time the imported profile opens and then deleted. Saved passwords do not move between a Mac and Windows, or between Windows PCs. Anyone with a profile file can use its logins.
- `npm test` also runs on Windows.

## Local API

Turn it on under Automation, then send `Authorization: Bearer <token>` to `http://127.0.0.1:35100`.

```
GET    /profiles                 POST /profiles
GET    /profiles/:id             PATCH, DELETE /profiles/:id
POST   /profiles/:id/launch      returns wsEndpoint and debuggerAddress
POST   /profiles/:id/stop        POST /profiles/:id/clone
GET    /profiles/:id/cookies     PUT  /profiles/:id/cookies
POST   /profiles/:id/type        {"text": "...", "min": 60, "max": 180}
GET    /proxies                  POST /proxies   {"proxy": "socks5://..."}
POST   /proxies/:id/check        GET  /groups    GET /status
```

- Puppeteer: `puppeteer.connect({ browserWSEndpoint: wsEndpoint })`
- Playwright: `chromium.connectOverCDP(wsEndpoint)`
- Selenium: set the Chrome option `debuggerAddress`

## Known limits

- Masking is done with scripts, not a modified Chromium. Determined sites can detect it, and font masking is basic.
- A custom Chromium build like Incogniton is a separate project. ProfileDock uses the real Google Chrome on this Mac, which looks like a normal browser and can play Widevine video.
- Chrome for Testing remains available as a fallback. It has no Widevine, so Netflix and similar services will not play.
