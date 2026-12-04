# Screenshots

All three files `screenshots.json` names are present. They were captured from
the running plugin, not mocked up.

| File | Shows |
|---|---|
| `screenshot-1-bell.png` | The session header, cropped to the right side: the notification bell sits **left of the theme switcher** |
| `screenshot-2-panel.png` | The settings panel open — permission row, per-event switches, quiet hours, test button |
| `screenshot-3-notification.png` | A real Windows banner raised by the panel's **发送测试通知** button |

## How shot 3 was produced

It is a real OS toast, not a drawing. The panel's own button was clicked in a
headed Chrome on the live GUI, then the banner was captured from the screen and
cropped to the toast alone.

That matters because it goes through `sendTestNotification()` — the same path a
user takes — so the banner shows the shipping copy:

```
DSH 会话通知测试
如果你看到这条通知，说明通知链路正常（<time>）
```

`127.0.0.1:3080` under it is Chrome attributing the notification to the origin.
The banner is **not** sticky for the test, by design: only approvals and
questions use `requireInteraction`.

Re-capturing it needs a window (Windows toasts do not render headlessly) and a
fresh permission grant, so it is a manual step, not part of CI.

## Rules the registry enforces

- 1–8 images; three is deliberate — control, settings, outcome.
- **Raster only** (png/jpg/jpeg/webp). The bundle icon is SVG, which is fine for
  the plugin row but refused as a storefront tile.
- Paths are relative to `screenshots.json` and may not leave the plugin
  directory (no leading `/`, no `..`).
- Absolute URLs would also be accepted, but only GitHub-hosted `https`
  (`raw.githubusercontent.com`, `user-images.githubusercontent.com`,
  `camo.githubusercontent.com`, `github.com` attachments). Third-party hosts are
  rejected for user-privacy reasons. Relative paths are the better default: a
  rename breaks visibly in this repo instead of rotting silently.
- Images live here, so swapping one later needs only a push to this repo — no
  registry PR, no waiting on a maintainer.

Check the declaration with:

```sh
node scripts/validate-screenshots.mjs .
```

## Ordering

Array order is display order: *where is it* → *what can I configure* → *what does
it do for me*. If a better narrative emerges, reorder freely.
