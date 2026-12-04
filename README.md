# YT Syncer

### Your YouTube. Your Phone. One Local Network.

Control YouTube playback on your laptop from a mobile browser on the same local
network. Search for music on your phone, then play it in the YouTube tab that is
already open on your laptop.

[![Node.js](https://img.shields.io/badge/Node.js-18.x%20%7C%2020%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)

## Overview

YT Syncer is a local-network YouTube remote. A React web app on your phone pairs
with a Node.js server running on your laptop. The server relays authenticated
commands to a Chrome extension, which operates an **existing** YouTube or YouTube
Music tab. Video playback stays on the laptop; the mobile app does not embed a
player or open a laptop tab for every selection.

## Features

### Implemented in V1

- Pair a mobile browser with the laptop by scanning a QR code. Pairing codes
  expire after two minutes and can be used once.
- Authenticate the paired mobile session; disconnecting revokes that session.
- Show live phone connection status on the laptop pairing page, including device
  name and connection duration.
- Search YouTube music videos from the mobile app, with thumbnails, channel
  names, durations, and paginated results.
- Play a selected search result in the laptop's existing YouTube tab.
- Play, pause, skip to the previous/next YouTube item, seek, adjust volume, and
  mute or unmute.
- Synchronize playback state, including title, position, duration, volume, and
  paused/playing state, over Socket.IO.
- Add tracks to an in-memory queue, play a track next, remove or clear queued
  tracks, and advance to the next queued track when the current video ends.
- Use a mobile-first dark interface with Search, Now Playing, Queue, and a
  persistent mini-player.
- Authenticate the Chrome extension separately from the mobile device.

### Not included in V1

There is no persistent playlist/library storage, installable PWA, voice search,
or automatic Windows startup. The queue is held in server memory and is lost
when the server restarts.

## Architecture

```mermaid
flowchart LR
    Phone["Android phone<br/>React + Vite web app"]
    Server["Laptop backend<br/>Express + Socket.IO"]
    Extension["Chrome extension<br/>Manifest V3"]
    Tab["Existing YouTube /<br/>YouTube Music tab"]
    API["YouTube Data API v3"]
    Shared["Shared TypeScript<br/>types + Zod schemas"]

    Phone -->|"Pairing and search over HTTP<br/>Authenticated commands over Socket.IO"| Server
    Server <-->|"Authenticated Socket.IO<br/>commands and playback state"| Extension
    Extension -->|"Content script controls the player"| Tab
    Server -->|"Music search and video details"| API
    Shared -.-> Phone
    Shared -.-> Server
    Shared -.-> Extension
```

- **React/Vite mobile app** displays the pairing flow, music search, queue, and
  playback controls. The desktop pairing page is served by this same app.
- **Express backend** creates pairing sessions, serves health and search
  endpoints, validates commands, and manages the in-memory queue.
- **Socket.IO** carries authenticated mobile commands and extension responses,
  live playback state, queue updates, and desktop connection status.
- **Chrome Manifest V3 extension** authenticates as the configured extension,
  discovers existing YouTube tabs, and uses a content script to control the
  video element and visible YouTube navigation controls.
- **Shared package** defines Socket.IO event contracts, TypeScript types, and
  Zod schemas used to validate payloads across the workspaces.
- **YouTube Data API v3** provides search results and video duration metadata.
  Requests are made by the backend; the API key is not part of the mobile app
  or extension bundle.

## Tech Stack

| Area | Technologies |
| --- | --- |
| Runtime and language | Node.js, TypeScript 5.6 |
| Workspaces and development | npm workspaces, concurrently, tsx |
| Backend | Express 4, CORS middleware, Socket.IO 4, Zod, dotenv, `qrcode` |
| Mobile and desktop web UI | React 18, React DOM, Vite 5, Tailwind CSS 3, PostCSS, Autoprefixer, lucide-react, Socket.IO client |
| Browser extension | Chrome Manifest V3 APIs, esbuild, Socket.IO client |
| Tests | Node.js test runner through `tsx` |

## Project Structure

```text
yt-syncer/
├── apps/
│   ├── server/
│   │   ├── src/
│   │   │   ├── config/       # Validated environment configuration
│   │   │   ├── extension/    # Extension authorization and connection registry
│   │   │   ├── pairing/      # Pairing sessions, QR generation, LAN discovery
│   │   │   ├── queue/        # In-memory music queue
│   │   │   ├── youtube/      # YouTube Data API search
│   │   │   └── index.ts      # Express routes and Socket.IO handlers
│   │   ├── test/             # Backend unit tests
│   │   └── package.json
│   ├── mobile/
│   │   ├── src/
│   │   │   ├── App.tsx       # Pairing, sessions, and desktop status
│   │   │   ├── MusicRemote.tsx
│   │   │   └── RemoteControl.tsx
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   └── package.json
│   └── extension/
│       ├── src/
│       │   ├── background/   # Authenticated server connection and tab routing
│       │   ├── content/      # YouTube player commands and state reporting
│       │   └── options.ts    # Extension connection controls
│       ├── scripts/
│       │   └── send-command.mjs # Optional local command-line test helper
│       ├── test/             # Extension unit tests
│       ├── manifest.json
│       ├── build.mjs
│       └── package.json
├── packages/
│   └── shared/
│       └── src/              # Event contracts, types, and Zod schemas
├── .env.example
├── .gitignore
├── package.json              # Workspace scripts
└── package-lock.json
```

The extension build output is generated under `apps/extension/dist/` and is not
source-controlled.

## Prerequisites

- Node.js 18.x or 20+ (Node.js 20 LTS is recommended). The project
  does not currently pin a Node.js version in `package.json`.
- npm, installed with Node.js.
- Google Chrome or a compatible Chromium browser (the extension manifest
  specifies Chrome 116 or newer).
- An Android phone with a camera and a modern browser.
- Laptop and phone connected to the same Wi-Fi/local network. Guest networks
  that isolate clients may prevent communication.
- A YouTube Data API v3 key to use search. Playback and pairing do not require
  search to be configured.

## Installation and Setup

The commands below use Windows PowerShell for environment-file setup. Run all
npm commands from the repository root.

### 1. Clone and install

```powershell
git clone <repository-url> yt-syncer
Set-Location yt-syncer
npm install
Copy-Item .env.example .env
```

Replace `<repository-url>` with the GitHub repository URL.

### 2. Configure environment variables

Edit the root `.env` file. Add your YouTube Data API v3 key to enable search.
Leave `EXTENSION_ID` out until Chrome provides the extension ID in the next
step. See [Environment Variables](#environment-variables) for all options.

### 3. Build and load the extension

```powershell
npm run build:extension
```

1. In Chrome, open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select `apps/extension/dist`.
4. Copy the extension ID shown on its card into the root `.env`:

   ```dotenv
   EXTENSION_ID=abcdefghijklmnopabcdefghijklmnop
   ```

   Replace the example with the actual ID displayed by Chrome.

### 4. Start the server and mobile app

```powershell
npm run dev
```

This starts the backend and Vite mobile/desktop app together. By default, the
backend listens on port `3000` and Vite on port `5173`. On startup, the backend
detects a private LAN IPv4 address and prints a terminal QR code and mobile URL.
You can also open the desktop pairing page at `http://localhost:5173/`.

To run them in separate terminals instead:

```powershell
npm run dev:server
npm run dev:mobile
```

### 5. Authorize and connect the extension

With the backend running and `EXTENSION_ID` configured, authorize the installed
extension from a PowerShell window on the laptop:

```powershell
Invoke-RestMethod -Method Post `
  -Uri http://127.0.0.1:3000/api/extension/authorize `
  -ContentType 'application/json' `
  -Body '{}'
```

On `chrome://extensions`, open the YT Syncer **Details** page and choose
**Extension options**. Select **Connect / retry** and confirm that the status is
**Connected**. Keep an existing YouTube or YouTube Music tab open.

### 6. Pair the phone and start playback

1. Open `http://localhost:5173/` on the laptop and wait for the QR code.
2. Scan it with the Android phone camera. The QR opens the mobile web app with
   the laptop's LAN address and temporary pairing code.
3. Search for a song on the phone and tap its play control. Playback should
   start in the existing YouTube tab on the laptop.
4. Use **Now Playing** for playback controls and **Queue** to manage upcoming
   tracks.

If automatic LAN detection chooses the wrong network adapter, set `LAN_IP` to
the laptop's private Wi-Fi IPv4 address and restart the app. If the phone cannot
reach the laptop, allow Node.js through Windows Defender Firewall for **Private
networks**. YT Syncer does not add firewall rules automatically.

## Environment Variables

The backend reads the root `.env` file. Vite also reads the root file for its
mobile host and port settings.

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `PORT` | `3000` | No | Backend HTTP and Socket.IO port. |
| `HOST` | `0.0.0.0` | No | Backend bind address. Use `0.0.0.0` for phone access over the LAN. |
| `MOBILE_PORT` | `5173` | No | Vite port; keep it consistent with the URL and pairing origin. |
| `MOBILE_HOST` | All interfaces | No | Optional Vite bind host. Leave unset for the default LAN-accessible host. |
| `LAN_IP` | Auto-detected | No | Override the detected private IPv4 address used in pairing links. |
| `EXTENSION_ID` | Unset | Needed for extension control | The 32-character ID shown for the unpacked extension in Chrome. |
| `YOUTUBE_API_KEY` | Unset | Needed for search | YouTube Data API v3 key. Stored and used only by the backend. |
| `YT_SYNCER_SESSION_TOKEN` | Unset | Optional CLI helper only | Paired mobile session token used by `send-command`; set only in the invoking shell and never commit or share it. |
| `YT_SYNCER_SERVER_URL` | `http://127.0.0.1:3000` | No | Optional server URL override for the `send-command` helper. |

The `.env.example` contains placeholders only. Keep real values in
`.env`; do not commit or share it. The root `.gitignore` excludes `.env`,
`node_modules`, and `dist` output.

Example:

```dotenv
PORT=3000
HOST=0.0.0.0
MOBILE_PORT=5173
YOUTUBE_API_KEY=YOUR_YOUTUBE_DATA_API_V3_KEY

# Optional overrides:
# MOBILE_HOST=0.0.0.0
# LAN_IP=192.168.1.23
# EXTENSION_ID=abcdefghijklmnopabcdefghijklmnop
```

## How to Use

1. Start YT Syncer on the laptop with `npm run dev`.
2. Open the desktop pairing page and scan its QR code with the phone. The
   temporary code is single-use and expires after approximately two minutes.
3. The phone establishes its authenticated session and shows the music remote.
4. Search by song or artist. Search uses the YouTube music category and returns
   video details and duration when available.
5. Tap a result to navigate the laptop's existing YouTube tab to that video.
6. Control playback from **Now Playing**. Add tracks to the queue from Search
   and manage them from **Queue**.
7. Use the paired-device information control to see connection details or
   disconnect. Disconnect revokes the mobile session.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| Phone cannot connect to the laptop | Confirm both devices are on the same non-isolated Wi-Fi, the backend uses `HOST=0.0.0.0`, and Windows Firewall allows Node.js on private networks. Use the LAN IP printed by YT Syncer, not `localhost`, on the phone. |
| QR code is expired or already used | Generate a fresh QR on the laptop pairing page. Each temporary pairing code can be used only once and lasts about two minutes. |
| QR shows the wrong laptop address | Find the laptop's Wi-Fi IPv4 address and set `LAN_IP` in `.env`; restart the server to regenerate pairing links. |
| Extension is not connected | Check `EXTENSION_ID` against the ID in `chrome://extensions`, restart the server after changing `.env`, authorize the extension using the command above, then use **Connect / retry** in Extension options. |
| YouTube tab is not detected | Open or reload an existing `https://www.youtube.com/` or `https://music.youtube.com/` tab. The extension controls existing tabs; it does not create one for you. |
| Search says it is not configured | Set `YOUTUBE_API_KEY` in the root `.env`, ensure YouTube Data API v3 is enabled for the key's Google Cloud project, and restart the server. |
| Search fails or is rate-limited | Check server connectivity and the Google API project's quota and key restrictions. Search requests go through the backend; do not put the key in frontend code. |
| Port is already in use | Change `PORT` and/or `MOBILE_PORT` in `.env`, then restart. Keep the ports aligned with the URLs and Vite proxy configuration. |
| Extension reports an invalidated context | Reload YT Syncer from `chrome://extensions`, refresh the YouTube tab, and reconnect from Extension options. |
| Playback does not start automatically | Browser autoplay policies can require starting playback manually once in YouTube, then retrying from the phone. |

## Security and Privacy

- Pairing uses a random, single-use temporary token with a short expiry. The
  backend stores its hash; after pairing, the mobile app receives a separate
  session token. Mobile sessions expire after 12 hours and can be revoked by
  disconnecting.
- The extension has its own separate session and is restricted to the extension
  ID configured by the laptop host.
- Search requests require an authenticated mobile session. The YouTube API key
  remains on the backend and must be kept out of source control.
- The QR code and the printed pairing URL contain a temporary pairing token.
  Treat an active QR code or pairing terminal output as a secret; do not post or
  share it.
- Communication is intended for a trusted local network. The development
  configuration uses HTTP/WebSocket rather than TLS; do not expose the server
  ports directly to the public internet.
- The project does not configure firewall rules or claim to prevent network
  observers from seeing local traffic.

## Roadmap

### Completed in V1

- QR pairing, authenticated mobile sessions, and live desktop connection status.
- YouTube music search and playback in an existing laptop tab.
- Remote playback controls and playback-state synchronization.
- In-memory queue with basic queue operations and automatic advance.

### Possible future improvements

- Installable Progressive Web App (PWA).
- Voice search.
- More advanced queue management.
- Persistent playlists and library storage.
- Optional automatic startup on Windows.
- Further mobile experience and accessibility refinements.

These are ideas, not implemented V1 features.

## Development Checks

Run the available type checks, tests, and builds from the repository root:

```powershell
npm run typecheck
npm run test -w @yt-syncer/server
npm run test -w @yt-syncer/extension
npm run build -w @yt-syncer/mobile
npm run build:extension
```

The root package does not define a single `test` script; run tests through the
server and extension workspaces as shown.

The extension workspace also provides an optional `send-command` helper for
manual playback checks. It requires `YT_SYNCER_SESSION_TOKEN` in the current
shell; do not store that session token in `.env`, source files, or logs.

## License

There is currently no `LICENSE` file, so this repository has no explicit
open-source license. No license has been added; the project owner should choose
one before granting reuse or distribution rights.
