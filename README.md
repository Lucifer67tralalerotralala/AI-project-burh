# Studio Desk — Electron project

A desktop playground inspired by Claude AI Studio, built with Electron, TypeScript, and Vite.

## Build on Windows

Install Node.js 22 or newer, open PowerShell in this folder, then run:

```powershell
npm install
npm run build
npx electron-builder --win nsis --x64 --publish never
```

The Windows x64 NSIS installer is written to `release/`.

## Build automatically on GitHub

This repository includes `.github/workflows/build-windows.yml`. Push to `main` or manually run **Build Studio Desk for Windows** in the GitHub Actions tab. Download the `StudioDesk-Windows-x64` artifact after the workflow succeeds.

## API key and privacy

- Enter your Gemini API key inside the desktop app.
- Do not put API keys in source files, notebooks, GitHub commits, or ZIP archives.
- The app stores the key using Electron's `safeStorage` encryption on the computer.
- The app sends prompts and selected project file contents to Google's Gemini API when needed for a response. Review Google's current API data-use terms before using private or sensitive project files.

## Custom OpenAI providers

Click **Custom OpenAI providers** in the sidebar (under CONNECT). A single scrollable window opens over the agent area; close it with the **×** button, **Esc**, or by clicking **Playground**.

Fill in Provider ID, Display name, Provider API (OpenAI Compatible), Base URL (for example `http://localhost:20128/v1`), an optional API key, one or more models (ID, name, Reasoning / Image flags) and optional headers, then press **Save**. Studio Desk checks that the server is reachable (`GET {Base URL}/models`), saves the provider, and shows a confirmation card in the bottom-right corner named after the Display name. The models then appear in the model picker (**Custom** tab) and work with the chat and the coding agent (tool calls, streaming, reasoning output), using `POST {Base URL}/chat/completions`.

- API keys and header values are encrypted with Electron `safeStorage` and are never sent to the UI. Provider metadata is stored in `providers.json` in the app's user-data folder.
- Saving again with an existing Provider ID replaces that provider. Remove a provider with the trash icon in the "Connected providers" list.
- Billing and limits are handled by your provider, not Google.

## Models and costs

The model picker uses a small allowlist and only displays models that the API key can currently see. `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` and `gemini-2.5-flash` are documented with a free tier. `gemini-3.8-flash` is a **paid** model (introductory price $0.75 input / $3.75 output per 1M tokens through 2026-12-31, then $1.50 / $7.50) and needs billing enabled on the key's project. Check Google's pricing page before use.

Gemini 3.8 Flash supports thinking levels `low`, `medium`, `high` only (`minimal` returns an error). Thinking defaults to the lowest level for speed; raise it in Run settings for harder problems.

## Coding agent and Full access

1. Click **Coding agent** (on by default). Optionally pick a folder with **Open folder**; otherwise the agent works from your home folder.
2. **Full access** is on by default. Gemini can then list, read, search, write and edit any file on the computer and run any shell command with `run_command` (cmd.exe by default on Windows, or PowerShell/bash), with no confirmation dialogs. Commands can run in the background (dev servers, GUI apps), time out after 120 s by default (up to 30 min), and are killed when you press Stop.
3. Turn **Full access: off** to go back to the sandbox: paths are confined to the project folder and the only command allowed is an approved `npm run build/test/lint/typecheck/check`.

Full access means the model can delete files, install software and change system settings if it decides to. Keep backups of important work.

## Web access (built in, no keys)

The agent can search and read the whole internet on its own, in every chat (Coder on or off). It has three tools: `web_search`, `web_fetch` and `web_download`. They run in the background and never appear as cards in the chat; the normal "working" indicator shows instead.

- **Search** tries DuckDuckGo, Bing, Brave, Mojeek and DuckDuckGo Lite in turn (an engine that blocks us is skipped for 5 minutes). No API key, account or paid service.
- **Read** opens pages in a hidden Chromium window, so JavaScript-rendered sites, redirects and cookies work. Pages come back as clean text with headings, lists, tables, code and real links. Long pages are read in windows (`offset`), results are cached for 10 minutes, and the model can run a small script in the page (click, scroll, extract). PDFs, JSON, XML and plain-text files are read directly (PDF text is extracted when the file has a text layer; otherwise the file is saved and the model uses the shell).
- **Download** saves any file to `Downloads\StudioDesk` (or to a path the model chooses; inside the project folder when Full access is off), with redirect handling, real filenames, a size limit and cancel support. The model can then unzip, run or read it with the file and shell tools.
- Only `http://` and `https://` addresses are opened. The hidden browser uses a private in-memory profile, never your logins.

Search engines occasionally change their page layout. If search ever stops returning results, the selectors in `extractSearchInPage` in `electron/web.cjs` are the only thing to adjust.

## /compact

Type `/compact` and press Enter. The model writes a summary of the session; as soon as it starts arriving, every earlier message disappears and only that summary paragraph stays on screen. The chat then simply continues, with the model working from the summary.

## Streaming and activity

Assistant text is rendered as streaming events arrive. Tool and model-step activity appears in compact expandable cards beneath the response.

## Clawd pet, notifications and icon

- **Dizzy**: circle the mouse around Clawd 3+ times and he gets dizzy, topples over, lies still for a few seconds, then slowly gets back up (he ignores you meanwhile).
- **Hanging by a leg** is real rigid-body physics now: swing the mouse in circles and he swings in circles; let go and he flies off with the speed of the swing.
- **Walking without gravity**: he strolls around his home panel, and anywhere on screen once you have moved him. Double-click sends him home.
- **Bell** (bottom-left of the sidebar): click to ring it silently; it turns blue. While it is blue, a themed popup appears in the bottom-right corner of the screen whenever the agent finishes (click the popup to bring the app to the front).
- **Icon**: `electron/icon.ico` / `electron/icon.png` (used for the window, installer and desktop shortcut).
