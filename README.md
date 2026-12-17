# Cafe Studio

All your shop tools in one Windows desktop app: Passport Photo, WhatsApp Print, Photo & Document, PDF & Image Editor, plus any HTML tool you add.

## Build the .exe on GitHub (no software needed on your PC)

1. Create a new repository on GitHub (for example `cafe-studio`). It must be **public** if you want automatic updates (see below); the tools contain no secrets, because QR keys and tokens are never uploaded.
2. Upload everything in this folder, including the hidden `.github` folder.
   - On the repository page choose **Add file > Upload files**, drag in all files and folders, then **Commit changes**.
   - If the `.github` folder does not upload, create `.github/workflows/build.yml` with **Add file > Create new file** and paste the file content.
3. Open the **Actions** tab. **Build Cafe Studio (Windows)** starts on its own (about 5-8 minutes).
4. When it shows a green tick, open the run and download **Cafe-Studio-Windows** under *Artifacts*:
   - `Cafe-Studio-Setup-x.y.z.exe` - installer (desktop icon + Start menu, supports auto-update).
   - `Cafe-Studio-Portable-x.y.z.exe` - single exe, no install (cannot update itself).

## Automatic updates

1. Change `"version"` in `package.json` (for example `1.5.0`) and commit.
2. Create a tag with the same number: **Releases > Draft a new release > Choose a tag > `v1.5.0` > Publish**.
3. GitHub builds the app and attaches the installer and `latest.yml` to that release.
4. Every installed Cafe Studio checks for a new release at start and every 6 hours, downloads it in the background and shows **Restart and update** on the Home screen.

The installed app reads the release from your public repository. Private repositories are not supported for updates.

## Features

- **Menu bar** (File, Edit, View, Tools, Help) and **Command palette** (Ctrl+K) for every tool and command.
- **Jobs & Dues**: customer jobs with advance, tokens, who owes money, receipts on 58/80 mm thermal printers, rate card, WhatsApp messages with the text already typed.
- **Quick actions**: saved steps that drive a tool for you (for example latest customer photo → remove background → print).
- **Daily summary** to your phone by Telegram and/or email.
- **Shop PCs**: connect several PCs on the same network to send customer files and see all reports together (ports 5006 and 8766).
- **Multi-page scan to PDF**, join photos into a PDF, rename and search Customer Files.
- **Save diagnostics file** for support.
- **Live clock** (time and date) in the title bar.
- **Fit to window**: each tool is scaled to fit the window automatically (View > Fit to Window, Ctrl+0); zoom manually with Ctrl+ / Ctrl-.
- **Direct print**: Settings > Printing. Per tool: ask every time or print directly, printer, paper (A4, 4x6 in ...), copies, margins.
- **Customer Files**: files saved from WhatsApp Web, UIDAI and the scanner, with thumbnails, "Send to tool", and automatic deletion after N days.
- **Phone alerts**: notification and sound when a phone sends a file over the shop Wi-Fi.
- **Reports**: prints, scans, background removals, files received, earnings per day, manual sales, CSV export.
- **Staff mode**: admin PIN locks Settings, tool changes and server setup.
- **Backup and restore**: one .zip with tools, settings, QR keys and reports; optional automatic backup to a USB or Google Drive folder.
- **Tray and start with Windows**: the app keeps running in the tray so servers stay up.
- **Navigation**: reorder, rename, recolour, change icon or hide tools; new tools appear automatically.
- **Automatic setup**: installs Python 3.13 and the background-removal packages, and opens port 5006 for phones.

## Where the tools live

- Installed app: **Documents\Cafe Studio\tools** (copied from `default-tools` on first start).
- Portable: a `tools` folder next to the exe is used if it exists.
- Another folder: **File > Change Tools Folder**.

## Run from source (optional)

```
npm install
npm start
```
