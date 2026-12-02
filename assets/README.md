# Screenshot placeholders

The three files `screenshots.json` names do not exist yet. **Capture them
before the next publish**, or the market card shows three broken images.

## Why this matters

`screenshots.json` is read from the repo, so declaring it activates the
screenshots immediately. While the files are missing:

- the market's detail view requests a 404 from `raw.githubusercontent.com`
- the card looks broken, which is worse than declaring nothing — with no
  `screenshots.json` the market falls back to extracting images from the
  README

So this is a *skeleton*, not a shippable state. Either capture the three shots
below, or delete `screenshots.json` until you have them.

## What to capture

| File | Shot | Why it earns the slot |
|---|---|---|
| `assets/screenshot-1-bell.png` | The session header, cropped to show the bell sitting **left of the theme switcher** | Proves the control exists and where it lives — the thing users ask first |
| `assets/screenshot-2-panel.png` | The settings panel open: the enable row, the event switches, quiet hours, the test button | The feature surface in one frame |
| `assets/screenshot-3-notification.png` | An actual system notification on screen, browser minimized or another tab focused | The payoff — this is what the plugin is for |

## How

Captured from the running GUI at `http://127.0.0.1:3080` (refresh the page
first, it must be serving the current client bundle).

1. Open a session so the header renders.
2. Shot 1: crop to the header's right side. Keep it readable at small size.
3. Shot 2: click the bell, then capture the panel. Use a session with a
   plausible name — a real one reads better than `测试`.
4. Shot 3: minimize the window (or switch to another tab), then trigger
   the panel's **发送测试通知** button. The OS banner needs a real notification,
   so this one has to be taken from the desktop, not from a headless capture.

## Rules from the registry

- 1–8 images; three is deliberate (control, settings, outcome).
- **Raster only** — png/jpg/jpeg/webp. The bundle icon is SVG, which is fine
  for the plugin row but is *refused* as a storefront tile.
- Paths are relative to `screenshots.json` and may not leave the plugin
  directory (no leading `/`, no `..`).
- Images live in *this* repo, so swapping one later needs only a push here —
  no registry PR, no waiting on a maintainer.
- Absolute URLs would also be accepted, but only GitHub-hosted `https`
  (`raw.githubusercontent.com`, `user-images.githubusercontent.com`,
  `camo.githubusercontent.com`, `github.com` attachments). Third-party image
  hosts are rejected for user-privacy reasons. Relative paths are the better
  default: a rename breaks visibly in your own repo instead of rotting
  silently — 41 of the registry's 773 published screenshots are 404s for
  exactly that reason.

## Order

The array order is the display order. Current order follows the story:
*where is it* → *what can I configure* → *what does it do for me*. If a
better narrative emerges once the actual shots exist, reorder freely — this
is one of the few things you control outright.

`{"screenshots": [...]}` with a named field works identically if you prefer it.

## After adding the images

```sh
# screenshots are published from the repo, not from npm, but keep the
# tarball honest if you ever ship them there too
npm pack --dry-run
```

Then publish a patch version so npm and the repo stay in step:

```sh
npm version patch --no-git-tag-version
npm publish --registry https://registry.npmjs.org
```

**Do not** add `assets/` to the manifest's `files` unless the images are meant
to ship inside the npm tarball. Screenshots are fetched from GitHub, so they
do not need to be in the package — shipping them only inflates the download.
