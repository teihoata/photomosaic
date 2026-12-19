# Photomosaic

Turn a portrait into a print-ready photomosaic from your own photo library.

- **Website:** https://mosaic.marcusball.nz
- **Source:** https://github.com/teihoata/photomosaic
- **Default print:** 40 × 50 cm at 300 DPI (4724 × 5906 px) — fits a 42.4 × 52.4 × 3 cm frame

Everything runs locally on your machine. No API keys, accounts or cloud services are needed for the core mosaic; the optional Synology and Google Photos scripts only read your own libraries.

## Browser studio (no install)

Prefer not to use the command line? Open **https://mosaic.marcusball.nz/** — the studio in `web/` runs the same core pipeline entirely in your browser:

- Drop in a portrait and photos (files, folders, or `.zip` archives such as a Google Photos download), or click **Try the demo** first.
- Tile preparation (square face-friendly crop, 64-bit dHash dedupe, 3 × 3 CIELAB signatures), colour matching, branch fairness, tile tint and portrait blend all happen on your device. Nothing is uploaded.
- Tune tiles per row, portrait blend, tint and framing with a live preview, then export the 40 × 50 cm @ 300 DPI JPEG (with 300 DPI density metadata), web preview, 1:1 close-up and blend comparison strip.

The browser version is static HTML/CSS/ES modules with no build step or runtime dependencies; serve `web/` locally with `python3 -m http.server 5173 --directory web`. It needs a modern browser with ES modules, Canvas, Web Workers and `createImageBitmap`. HEIC support depends on the browser; JPEG/PNG/WebP work everywhere. The full 300 DPI export is best on a desktop browser. The CLI remains the way to pull directly from Synology Photos or a Google Photos shared album.

## What it does

- **Synology Photos (optional):** signs in over your LAN, lists recognised people in Personal and/or Shared Space, lets you pick people, and downloads their photos into `photos/synology/`.
- **Google Photos (optional):** downloads the images from a shared album link into `photos/google/`.
- **Prepare tiles:** extracts any `.zip` files, auto-rotates by EXIF, crops square with face/attention bias, removes near-duplicates with a 64-bit dHash, and indexes every remaining tile with a 3 × 3 CIELAB colour signature.
- **Match and render:** assigns tiles to a portrait target using perceptual 3 × 3 CIELAB distance, with usage balancing, spatial anti-repeat, optional group balancing and a subtle target portrait blend.
- **Print outputs:** print-ready JPEG (with 300 DPI metadata), optional PNG, web preview, 1:1 close-up, and a portrait-blend comparison strip. `scripts/add-text.mjs` adds a gallery border or bottom caption.
- **Private by default:** photos, target, generated outputs and caches are all gitignored.

## Requirements

- Node.js 20+ (Sharp needs a platform binary from npm)
- At least two images: one target portrait and several source photos. More source photos give better colour and detail.

## Quick start

```bash
npm install
mkdir -p photos target
# 1. Put source photos somewhere under photos/ (subfolders become optional groups)
# 2. Put the portrait to recreate in target/ (e.g. target/portrait.jpg)
npm run prepare-tiles
npm run build
```

Outputs are written to `output/`:

- `mosaic_40x50cm_300dpi.jpg` — print-ready 40 × 50 cm @ 300 DPI (`4724 × 5906 px`)
- `preview_web.jpg` — screen preview
- `closeup_1to1.jpg` — 1:1 print-scale zoom
- `blend_comparison_35_44_52_60.jpg` — portrait blend comparison strip

## Importing photos

### Drop files into `photos/`

Any images under `photos/` (jpg, jpeg, png, webp, heic, heif, tif, tiff, avif) are picked up by `prepare-tiles`. `.zip` archives in `photos/google/` are extracted automatically.

### Synology Photos (optional)

```bash
npm run synology
```

The script prompts for your NAS URL, username, password and 2FA code when needed. Credentials are used only for that run and are never written to disk. It downloads the selected people's photos into `photos/synology/` and de-duplicates across group shots.

```bash
npm run synology -- --url https://nas.local:5001 --space both --original
```

### Google Photos shared album (optional)

```bash
npm run google -- "https://photos.app.goo.gl/..."
```

Downloads images from a shared album into `photos/google/`, naming files by a hash of their URL so re-running only fetches new ones.

## Tuning the build

```bash
# More tiles (48 x 60 = 2,880 tiles)
npm run build -- --cols 48

# Larger, easier-to-see tiles (32 x 40 = 1,280 tiles)
npm run build -- --cols 32

# Adjust portrait blend (0 = pure tiles, 0.25 = subtle, 0.44 = stronger)
npm run build -- --blend 0.25

# Also export a lossless PNG
npm run build -- --png

# Custom framing of the portrait (attention | center | top | north)
npm run build -- --crop top

# Use face-clarity regions (normalized cx,cy,rx,ry,weight; semicolon-separated)
npm run build -- --face-boost 0.24 --faces "0.5,0.4,0.14,0.13,1"

# Balance groups from subfolders (e.g. source folders under photos/)
npm run build -- --group-caps "source_a=0.18,source_b=0.10" --group-alias "source_a_google=source_a"
```

Useful options: `--min-dist`, `--usage-weight`, `--max-reuse`, `--priority-groups`, `--tile-tint`, `--seed`, `--no-fair`, `--fair-reuse`, `--width-cm`, `--height-cm`, `--dpi`.

## Adding text

```bash
npm run add-text -- "A portrait in pictures"
```

Creates a gallery-border version and a full-bleed bottom-caption version from `output/mosaic_40x50cm_300dpi.jpg` (or `.png` if present).

## Privacy

Do not commit `photos/`, `target/`, `output/` or `.cache/` — they contain personal images and generated likenesses. The repository's `.gitignore` excludes them and the optional import scripts never store credentials.

## License

MIT © Marcus Ball. See [LICENSE](LICENSE).
