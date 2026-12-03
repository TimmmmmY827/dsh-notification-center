English | [中文](https://github.com/610la/dsh-notification-center/blob/main/README.md)

# DSH Notification Center

> ⚠️ This is a third-party community plugin, **not an official DeepSeek Harness product**.

> This repository is a fork of [610la/dsh-notification-center](https://github.com/610la/dsh-notification-center).
> See "Changes in this fork" below.

A **notification center** for DSH: when a conversation or task finishes, it pops a **browser system notification** and plays a **sound alert** — so you never miss a completed task, even in another window.

## Changes in this fork

1. **Completions in any session are announced**: page polling no longer filters by session (the original
   only announced the conversation currently open in the page).
2. **Host fallback when the page cannot notify — and by default every alert shows the host window**:
   a long-minimized tab gets frozen/discarded, so page JS stops running and neither the browser
   notification nor the sound can fire. The host process then shows a small always-on-top window
   (bottom-right, closes after 10s, with a system sound) — independent of the Windows notification settings.
   - Default policy `always`: the host window also appears while the page is open (more reliable; the page
     then only tops up its sound instead of showing a second browser notification)
   - To restore "browser notification while the page is alive, host window only for frozen/closed pages", set
     `DSH_NOTIFY_POPUP_MODE=auto` and restart DSH
   - Windows toasts are deliberately not used: a non-packaged desktop process on Windows 11 cannot get a
     toast displayed (it never reaches the shell notification database), even with a registered AUMID.
3. **Fix: silent notifications after a plugin reload**: queue ids started at 0, so after a reload every
   page's `lastId` was ahead of the new ids and all later records were filtered out. Ids now start from a
   timestamp.
4. **Waiting for input/approval is announced**: `ask_user_question` notifies immediately; approvals use the
   `approval/request` waterfall (only entered when the session policy really requires a user decision),
   without false positives.
5. **Diagnostics/test endpoints**:
   - `GET /dsh-notification-center/diag` — patch marker, page polling state, recent events and records
   - `GET /dsh-notification-center/native-test?title=&body=` — show the host window immediately

## Features

- 🔔 **Browser system notifications** + **sound alerts** (21 built-in sounds, all replaceable)
- 🖥️ **Native OS notifications**: when packaged as a desktop app (Electron/Tauri), it automatically uses native notifications from the host process, unaffected by shell permission restrictions
- 🎚️ **Per-event configuration**: notification toggle, sound type, custom sound file/URL, volume
- 🚫 Manual stop/interrupt of generation is **silent by default**; errors, token limits and blocks are notified
- ⏰ Instant alert when the model requests **approval** (not subject to cooldown)
- 💾 Settings are auto-saved and survive page refreshes

## Installation

One command (recommended):

```bash
dsh plugin --profile web add @lyhalal/dsh-notification-center
```

Restart DSH and the browser side loads automatically — no extra configuration.

> Manual equivalent: run `npm install @lyhalal/dsh-notification-center` in the DSH project,
> then add the following to the `plugins` list of the host `cordis.yml`:
> ```yaml
> plugins:
>   - from: '@lyhalal/dsh-notification-center'
> ```

## Usage

- **🔔 on the input bar**: quick toggles for "Browser notifications / Completion sounds", grant notification permission, and run a test
- **Settings → Notification Center**: full configuration
  - **Master switches**: browser notifications, completion sounds, notification permission, notification test, cooldown interval
  - **Events**: conversation done, subtask done, workflow done, background job done, approval pending
  - **Stop reasons**: error, max tokens exceeded, blocked, other, manual stop/interrupt
- Expand any category to configure: **sound type** (21 built-in / silent / custom file / custom URL), **volume**, **toggle** — the selected sound plays immediately for preview

## Native notifications

- In a **browser**, it uses web system notifications (grant permission once via the address bar)
- Packaged as a **desktop app** (Electron/Tauri), it automatically uses **native notifications from the host process** (Windows notification center / macOS Notification Center / Linux notify-send), shown as `DeepSeek Harness`, with **no browser-permission dependency** — it works even when the shell blocks web notifications
- In packaged environments, the "notification permission / grant" row is hidden automatically (native notifications need no browser permission)

## Notes

- In a browser, **allow notification permission** on first use: click "Grant" or "Test"
- Sounds play only after **at least one click on the page** (browser autoplay policy)
- Manual stop/interrupt is **silent by default**; enable it under "Stop reasons → Manual stop/interrupt" if you want it

## Uninstall

```bash
dsh plugin --profile web remove @lyhalal/dsh-notification-center
```

## Links

- npm: https://www.npmjs.com/package/@lyhalal/dsh-notification-center
- GitHub: https://github.com/610la/dsh-notification-center
