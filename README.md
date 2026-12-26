# Photomosaic

Turn a portrait into a print-ready photomosaic from your own photo library.

- **Website:** https://mosaic.marcusball.nz
- **Source:** https://github.com/teihoata/photomosaic
- **Default print:** 40 × 50 cm at 300 DPI (4724 × 5906 px) — fits a 42.4 × 52.4 × 3 cm frame

Use it in the browser, or from the command line with Node.js. Photos are processed on your own machine, with no API keys or accounts. The optional Google Photos and Synology imports are the only parts that use the network.

## Browser studio (no install)

Open **https://mosaic.marcusball.nz/** and follow three steps:

1. **Choose your main photo.** The mosaic is built to look like this one.
2. **Add the tile photos.** Paste a Google Photos shared album link, or drop photos, folders or ZIP files. Duplicates are removed.
3. **Tune and export.** Pick a size, adjust the look with a live preview, and download the file.

Before you export you can:

- **Choose the detail:** **Balanced** (the default) puts smaller tiles on faces and strong shapes and larger ones in plain areas, **Faces first** goes further, and **Even** keeps every tile the same size.
- **Look closer:** zoom the preview and tap a tile to see its photo, drop that photo, or use a different one in that spot.
- **Place your main photo:** choose **Show original**, then drag and zoom it inside the print frame.
- **Add a border and caption:** a white border, with an optional line of words under the mosaic.
- **Make an explorable file:** one HTML file that opens in a browser with no internet. Pinch or scroll from the whole portrait down to single photos, tap a photo to see it, or play “find this photo”. Each photo is stored once, the dialog shows the estimated size for three qualities first, and the file is kept under 24 MB. **It contains the photos: anyone given the file can see them.** Photo names are left out. Some file and email previews (iPhone's Files among them) don't run scripts and show only the still picture.
- **Make a reveal clip:** a 6 to 8 second video that starts on a handful of tiles and pulls back to the whole mosaic, in portrait, square or story shape. It is recorded on your device (MP4 where the browser can, otherwise WebM).

### Numbers, words and shapes

At step 1 choose **Shape** instead of **Portrait**. The mosaic is then a big “50”, “MUM”, a name or a picture, filled with your photos. Three examples at the top of the page set one up in a tap.

- **Number or word:** up to 14 characters, macrons and accents included, in one of five bold fonts (Anton, Poppins, Nunito, Bitter, Pacifico). Longer phrases with a space go on two lines.
- **Picture:** heart, star, circle, house, paw, or a hand-drawn outline of New Zealand.
- **Colour:** **Natural** (the photos as they are, darker ones inside so the shape reads), **One colour**, or a **Gradient** from left to right.
- **Outside the shape:** white, a soft colour, or faint photos.
- **Edges:** tiles the outline crosses are split in four and cut along the line.
- **A main photo inside** (optional): the tiles form that photo, cut to the shape.
- **Favourite photos:** tap up to 8 and they get the most visible spots, larger where the print allows. No photo sits next to itself, unless the library is too small to avoid it.

Print sizes, the print-shop PDF, wall pieces, the explorable file, the reveal clip and the gift work as they do for a portrait. **Match my shape** turns the frame to suit it. A wall piece keeps the shape whole across the frames, so pick a layout that suits it: a wide word suits **3 in a row**, while a tall shape on three frames side by side leaves the outer ones blank.

The font outlines are stored as path data in `web/js/fonts/` (SIL Open Font License, see `web/js/fonts/OFL.txt`). `web/js/shape.js` lays the tiles out and `web/js/shape-paint.js` cuts and colours them, the same way in the browser, the files it makes and the command line.

### Give it as a present

**Make it a gift** turns the finished mosaic into a wrapped present. Add their name, yours and a message, pin up to ten favourite photos with a short caption each, and pick the photo the reveal starts on. The person who gets it unwraps it, reads your words, sees your moments, watches the photos fly in as the picture pulls back from the one you chose, and ends on the explorable mosaic, with **Replay** and **Make one for someone**. It works on a phone. With reduced motion switched on, nothing flies or moves on by itself.

- **The gift file (always available):** one HTML file made on your device, with no internet needed to open it. Nothing is uploaded. It lasts as long as the file is kept, and **anyone given it can see the photos**. Photo file names are left out. Like the explorable file, some file and email previews can't run it; it then says to open it in a browser.
- **A card to wrap with it:** an A6 PDF, printed on one side, that folds in half to an A7 card. Paste the web address where the present can be opened to get a QR code (written in `web/js/qr.js`, no dependencies), or leave it empty for a card without one.
- **A private link (only if the site switches it on):** see [Private gift links](#private-gift-links).

### For a printer or photo lab

After **Make my mosaic**, choose **Print-shop PDF** to get:

- **The print file:** one page with the full-resolution JPEG at the exact print size, with the title in the file's details. Tick **3 mm bleed and crop marks** for a print shop that trims; the bleed mirrors the picture's edge, so nothing inside the cut line is stretched or lost. Leave it off for a photo lab. (TrimBox and BleedBox are set either way.)
- **A print guide:** one A4 page with the size in cm and inches, DPI, the frame it fits, a paper suggestion and an ordering checklist.
- **A photo key** (optional): maps with grid references (A1, B7…) and a list of every photo, how often it was used and where.

Screen sizes and custom pixel sizes have no paper size, so they are worked out at 300 DPI. **See it framed on a wall** shows the mosaic to scale above a sideboard, with a choice of frame colour and mat. The PDF is written in plain JavaScript (`web/js/pdf.js`); the JPEG is referenced rather than copied, so it suits a phone's memory. It is not a PDF/X file: colour is sRGB with no embedded profile.

### Wall pieces: one picture across several frames

Under **What to make**, choose **Wall piece** for a mosaic far bigger than one frame.

- **Panels:** 2 (side by side or stacked), 3 in a row, 4 (2 × 2), 6 (3 × 2 or 2 × 3), 9 (3 × 3), or a triptych, whose side panels are one frame size smaller than its middle one.
- **Frames:** A4, A3, 30 × 40, 40 × 50 or 50 × 70 cm, portrait or landscape. **Automatic** turns them whichever way crops your photo least.
- **Gaps:** set the gap between frames and the width of the frame's own edge, in cm. The mosaic is made for the whole wall and the strips behind the gaps and edges aren't printed, so lines run straight across the frames. The preview covers those strips; use **Show original** to move a face clear of them.
- **See it on a wall:** the panels to scale with a sofa or a person, and the overall size.
- **How many photos:** it counts the tiles that will show and says how many photos to aim for (one for every 10 tiles, 200 at least). It warns when yours would repeat more than that.
- **Download:** one ZIP with a print file per panel (`panel-5_row-2_col-2_print.pdf`, JPEG, or both, with 3 mm bleed and crop marks if you want them) and `hanging-guide.pdf`: one A4 page with the numbered layout, spacing, total size, where each frame goes and a paper template tip. Each file can also be saved on its own. No photo names go in any of them.

Borders, captions and the photo key are for single prints only. The reveal clip and explorable file show the whole picture, without the gaps.

**Limits.** Panels are made one at a time at 300 DPI. No canvas holds a whole panel: tiles are drawn a band at a time and `web/js/jpeg-encoder.js` writes the JPEG in a worker, so a phone's canvas limit doesn't apply. What does count is the size of the finished files, which stay in memory or the browser's temporary storage until you leave the page, and time:

| Largest wall: 9 panels of 50 × 70 cm (163 × 223 cm, 439 megapixels) | Measured in desktop Chrome at a phone-sized window |
| --- | --- |
| Time to make all 9 | 45 to 90 seconds |
| Longest the page was busy at once | 0.1 s (0.3 s in an earlier run) |
| Largest canvas used | 2.4 megapixels (an iPhone allows 16.7) |
| ZIP | 45 to 70 MB with drawn test pictures; real photos have more detail, so allow up to about 150 MB |

A real phone is slower, and has not been timed. Keep the page open and the screen on. If the device runs short of memory, the app offers the same wall at a lower DPI, or choose smaller or fewer panels. A ZIP can't be over 4 GB; the largest wall is far below that.

Your work is saved in the browser as you go (one mosaic per browser, on that device only, at most 150 MB of photos, the oldest unused left out first). After a reload, **Carry on** brings it back without loading the album again; **Forget this mosaic** deletes it.

Sizes: 40 × 50 cm, A4, A3, 16 × 20 in and 30 × 30 cm at 300 DPI; phone and desktop wallpapers; or your own size in cm, inches or pixels. Print sizes turn to match your main photo.

The studio in `web/` is plain HTML, CSS and ES modules with no build step or dependencies. It needs a current Chrome, Edge, Firefox or Safari. HEIC files open only in browsers that support them (Safari); a Google Photos link avoids the problem. Very large sizes may be more than a phone can make: iPhones stop at about 16.7 million pixels, which 40 × 50 cm, 16 × 20 in and A3 at 300 DPI exceed. When that happens the app offers the same print at a lower DPI (230 for 40 × 50 cm) in one tap.

### Build it: studs, beads, diamond dots and cross-stitch

Above step 1, choose **Build it** instead of **Photo mosaic**. Only the main photo is needed; it becomes a pattern to make by hand.

- **What to build:** 1 × 1 brick studs (round or square) on baseplates, fuse beads on pegboards, diamond dots (2.5 mm drills), or cross-stitch.
- **Size:** choose the board and how many across and down. You see the finished size in cm, the number of pieces, and a rough cost from a price per piece you can change. The starting prices are guesses, and boards, cloth and glue aren't included.
- **Colours:** 8 to 40, picked for your photo from a built-in list for each craft. **Blend** mixes pieces to smooth skies and skin. **Extra care with faces** gives skin more of the colours and keeps eyes and mouths crisp.
- **Move photo** places it in the frame. Zoom in to see single pieces; tap one for its colour and place.
- **Parts list:** choose a colour to see where it goes, **lock** it so it always stays, or **merge** it into another. Counts update at once, and merges can be undone.
- **The instruction pack:** an A4 PDF with a cover, a parts list (swatch, name, symbol, count, and count with 5% spare), and a page per board with a numbered grid, a symbol in every square that reads in black and white, and a “you are here” map. Also a CSV parts list and a picture. Cross-stitch adds an estimate of skeins.

Colour names and values are this project's own, not a maker's. Match them to a shop's by eye or by the sRGB numbers; screens and real pieces differ, so check a few before buying them all. Limits: 12 boards each way and 160,000 pieces.

The code: `web/js/pattern-palettes.js` (colours), `pattern.js` (quantising in OKLab, counts), `pattern-paint.js` (the look), `pattern-pdf.js` (the pack), `build-ui.js` and `pattern-worker.js` (the studio). The [command line](#build-it-patterns) uses the same modules.

### How the matching works

- **Finding what matters** (`web/js/detail-map.js`): the browser's own `FaceDetector` where there is one; everywhere else, patches of skin colour with a face's outline and detail inside, plus strong shapes. It all runs on your device.
- **Mixed tile sizes** (`web/js/tiling.js`): half-size, usual and double-size tiles share one grid, so they always meet exactly. Tiles never go under 2.5 mm in print, or so large that the stored photos look soft; when that rules out small tiles, every tile stays the same size.
- **Matching** (`web/js/match.js`): each tile is compared as a 4 × 4 grid of CIELAB colours, so light, shade and edges line up. Faces choose their photos first, then photos trade places wherever that looks better or moves copies apart. With a small library, small tiles do repeat photos more often: 200 or more photos helps most.
- **Checking it** (`test/sharpness.test.js`): builds a made-up face with the old and the new solver and fails unless the new one is measurably closer to the picture (SSIM, seen from a normal distance) with no more tint.

The command-line scripts below keep their own even grid.

### Run it locally

```bash
npm run web     # http://localhost:8787, with album links working
```

Any static file server also works (`python3 -m http.server 5173 --directory web`). Without the proxy, the app replaces the album link box with instructions for the Google Photos **Download all** ZIP.

### Tests

Without a browser (no `npm install` needed, though without it the command-line tests are skipped):

```bash
npm test
```

The browser tests (`test/*-browser.test.js`) are skipped unless Playwright is found. It isn't a dependency of the project, so install it somewhere else:

```bash
npm install                                      # for the command-line tests
npm install --prefix ~/playwright playwright@1.66.1
~/playwright/node_modules/.bin/playwright install --with-deps chromium
PLAYWRIGHT_MODULE=~/playwright/node_modules/playwright npm test
```

**Big libraries** are measured by hand, not on GitHub. The first script draws 1,500 pictures (about 2 GB, none of them real photos) and their ZIPs; the second puts them through the studio in Chromium and notes time, stalls and memory. Delete the folder when you're done.

```bash
node scripts/make-test-library.mjs --out /tmp/library --count 1500 --zips 300,800,1500
PLAYWRIGHT_MODULE=~/playwright/node_modules/playwright node scripts/measure-big-library.mjs --library /tmp/library --count 1500 --as files
```

GitHub runs all of these on every pull request and every push to `main` (`.github/workflows/test.yml`), and there a skipped test fails the run. When `test/browser.js` exists, it also runs the browser tests in Firefox and WebKit, which you can do yourself with `BROWSER=firefox` or `BROWSER=webkit` after installing that browser.

## Shared-album proxy

Google's album pages can't be read by another website's JavaScript, so `server/` holds a small relay with no npm dependencies.

| Request | Answer |
| --- | --- |
| `GET /api/config` | `{}`, or what [private gift links](#private-gift-links) offer when on |
| `GET /api/health` | `{"ok":true,"service":"mosaic-album-proxy"}` |
| `GET /api/album?url=<link>&page=<token>` | Album title, photo ids and sizes, and the next page's token |
| `GET /api/image/<id>?s=320` | One resized WebP (256, 320, 400, 640 or 800 px on the long edge) |

- **Allowlist:** it only contacts `photos.app.goo.gl`, `photos.google.com` and `lh3.googleusercontent.com`, over HTTPS. Redirects are followed by hand and checked at every step. The image route takes an id, never a URL.
- **Nothing kept:** photos are streamed through, never written to disk, and links are never logged by the proxy. If you put another server in front, check that its access log leaves out `/api/` addresses, because they contain the album link.
- **Rate limits:** 30 album requests and 1,500 images per visitor per minute. The app waits and carries on if it reaches them.
- **Small downloads:** a 320 px WebP is about 30 KB. Photos aren't cropped by Google (`-c`), so the app's own crop can keep heads in the tile.

Google offers no official way to read someone's shared album, so this uses the same request as Google's public album page. **Google can change it without warning.** If that happens the app says so and points to the ZIP route, which doesn't depend on it.

### Deploy

`web/config.js` tells the app where the proxy is. The default, `albumApi: "auto"`, looks for `/api` on the same site.

**Option A: Docker, for example on a Synology.** One container serves the site and the proxy together:

```bash
docker compose -f server/docker-compose.yml up -d --build
```

Then point your tunnel or reverse proxy at port 8787. `CLIENT_IP_HEADER` names the header that holds the visitor's address, for rate limiting. The compose file sets it to `cf-connecting-ip`, which is right behind Cloudflare. Remove it if visitors can reach the container directly, because they could then fake the header.

**Option B: keep nginx for the site and add only the proxy.** Run the same container on nginx's Docker network as `mosaic`, and give the site its own server block:

```nginx
server {
    listen 80;
    server_name mosaic.marcusball.nz;
    root /srv/mosaic;
    location /api/ {
        access_log off;                 # addresses contain album links
        resolver 127.0.0.11 valid=30s;  # lets nginx start even if the container is down
        set $mosaic http://mosaic:8787;
        proxy_pass $mosaic;
        proxy_set_header Host $host;
    }
    location / { try_files $uri $uri/ =404; }
}
```

**Option C: Cloudflare Worker.** The site can stay on any static host:

```bash
# Set ALLOWED_ORIGINS in server/wrangler.toml to your site's address first
npx wrangler deploy --config server/wrangler.toml
```

Set `albumApi` in `web/config.js` to the `https://….workers.dev` address it prints. The free plan's daily request limit applies, and each photo is one request.

After updating a site behind Cloudflare, purge its cache so visitors don't get new HTML with old scripts.

## Private gift links

**Off by default.** A site with links off shows nothing about them, runs no upload code and stores nothing. Start the Node server (or the Docker image) with `GIFT_LINKS=on` to offer them. The Cloudflare Worker doesn't support them.

```bash
GIFT_LINKS=on GIFT_DIR=./gift-data npm run web
GIFT_LINKS=on docker compose -f server/docker-compose.yml up -d --build
```

What the maker and the server do:

- Uploading needs its own tick: it says the photos will be stored, until what date, and that anyone with the link can see them.
- The link has a random 128-bit id. A separate delete key stays in the maker's browser, with a **delete link** they can keep elsewhere.
- A present lasts **30 days**, stated on the page. Expired ones are deleted from disk when asked for and by an hourly sweep.
- The browser sends the photos, words and layout, never a page. The server checks each field and builds the page itself, so nobody can host their own HTML on your site.
- Pages are sent with `noindex`, `no-referrer`, `no-store` and a policy that lets them load nothing. No ids, names or captions are logged.
- Limits: 30 MB a present, 6 uploads an hour and 120 page views a minute per visitor, and `GIFT_MAX_TOTAL_MB` (default 2000) in all.
- Presents live in `GIFT_DIR` (the compose file uses a `gifts` volume). Back it up only if you mean to: a backup outlives the delete button.

Behind nginx, proxy `/api/` **and** `/g/` to the container, with `access_log off;` on both (the addresses are the secret) and `client_max_body_size 30m;`. Check that any other proxy or tunnel in front doesn't log them.

### Supporter extras (optional, off by default)

A one-off NZ$9 unlock: keep that gift page for a year, and make a 4K reveal video. Everything else stays free. With `GIFT_PAYMENTS` unset, nothing about payment is shown. It needs `GIFT_LINKS=on`.

| `GIFT_PAYMENTS` | What happens |
| --- | --- |
| unset or `off` | No payments, no payment code in the browser |
| `pretend` | Clearly labelled pretend payments, no keys, for trying it out |
| `stripe` | Stripe Checkout. Needs `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `PUBLIC_URL` (your site's address). Stays off if a key is missing |

For Stripe, add a webhook for `https://<your site>/api/stripe/webhook` with the events `checkout.session.completed` and `checkout.session.async_payment_succeeded`. The signature is checked with `node:crypto`, and only a paid NZ$9 session unlocks. Stripe is given a random reference, not the gift's address. Never commit keys. If a payment arrives after the present was deleted, the log says `paid_but_gone`: refund it in Stripe.

The video unlock is enforced in the browser only: someone who edits the code can make a 4K clip without paying. The year's storage is enforced by the server. 4K needs a device that can record that size, and is slow on older ones. Before taking real money, try it with Stripe test keys, and sort out your terms and refunds.

### Google Photos Picker API

Worth adding only if Google closes the shared-album route, or if people ask to pick from private albums. The [Picker API](https://developers.google.com/photos/picker/guides/get-started-picker) is official and lets someone choose photos from their own library, but:

- each person must sign in to Google and grant the `photospicker.mediaitems.readonly` scope;
- a public app [must be reviewed by Google](https://developers.google.com/photos/overview/configure-your-app) first, or people see an "unverified app" warning;
- image downloads [need the person's access token](https://developers.google.com/photos/picker/guides/media-items) and their addresses expire after 60 minutes. Google doesn't document browser (CORS) access to them, so expect to need a proxy that handles those tokens.

To add it, supply items shaped like `addAlbum` does in `web/js/app.js`: `{ path, group, load() }`, where `load()` returns the image.

## Command line: what it does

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

Downloads every photo (videos are left out) from a shared album into `photos/google/`, naming files by a hash of their URL so re-running only fetches new ones.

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

### Wall pieces

```bash
# Nine 50 x 70 cm frames, 2 cm apart, for frames with a 1.5 cm edge
npm run build -- --wall 3x3 --panel 50x70 --gap 2 --frame-edge 1.5

# A triptych with bleed and crop marks, as PDFs and JPEGs
npm run build -- --wall triptych --panel 40x50 --bleed --format both
```

`--wall` takes `2x1`, `1x2`, `3x1`, `triptych`, `2x2`, `3x2`, `2x3` or `3x3` (across x down), `--panel` takes `a4`, `a3`, `30x40`, `40x50` or `50x70`, `--turn` takes `auto`, `portrait` or `landscape`, and `--format` takes `pdf`, `jpeg` or `both`. The tile count suits the wall unless you give `--cols` (tiles across the whole wall). The ZIP, the same files loose, and `wall_preview.jpg` go to `output/`. The largest wall took about a minute and 1.7 GB of memory. `--png` and the size options apply to single prints only.

Useful options: `--min-dist`, `--usage-weight`, `--max-reuse`, `--priority-groups`, `--tile-tint`, `--seed`, `--no-fair`, `--fair-reuse`, `--width-cm`, `--height-cm`, `--dpi`.

## Shape mosaics

`--text` or `--shape` makes a number, word or picture from the indexed photos, with no main portrait needed.

```bash
npm run build -- --text 50 --colour gradient --colours "#e8702a,#7b2d8e"
npm run build -- --text "Māui" --font pacifico --outside soft --favourites nan.jpg,koro.jpg
npm run build -- --shape nz --outside ghost --wall 1x2 --panel a3 --format both
npm run build -- --shape heart --show-photo --target target/portrait.jpg
```

`--shape` takes `heart`, `star`, `circle`, `house`, `paw` or `nz`; `--font` takes `anton`, `poppins`, `nunito`, `bitter` or `pacifico`; `--colour` takes `natural`, `tint` or `gradient`; `--outside` takes `white`, `soft` (with `--soft "#f3e9d7"`) or `ghost`. `--favourites` names photos by file name. The size, `--dpi`, `--cols`, `--png` and wall options work as above; without a size, a wide shape turns the print to landscape. The group and face options don't apply.

## Build-it patterns

`npm run pattern` makes the same patterns as **Build it**. It needs only the main photo, not the indexed tiles.

```bash
npm run pattern -- --target target/portrait.jpg
npm run pattern -- --craft beads --boards 3x4 --colours 30 --title "Nan at Ōhope"
npm run pattern -- --craft studs --board 32 --shape square --dither none --price 0.1
npm run pattern -- --merge "Espresso=Ink black" --lock "Kōwhai gold"
```

`--craft` takes `studs`, `beads`, `dots` or `stitch`; `--board` takes `16`, `32` or `48` (studs), `29` or `52` (beads), `40` (dots), or the cloth count `11`, `14`, `16` or `18` (stitch); `--boards` is across x down (without it, a size that suits the photo); `--dither` takes `none`, `soft` or `full`; `--crop` takes `attention`, `center` or `top`; `--no-face-care` treats every part alike. `--merge` and `--lock` can be repeated. The PDF, CSV and JPEG go to `output/`, or to `--out`.

## Adding text

```bash
npm run add-text -- "A portrait in pictures"
```

Creates a gallery-border version and a full-bleed bottom-caption version from `output/mosaic_40x50cm_300dpi.jpg` (or `.png` if present).

## Privacy

In the browser, the explorable and gift files and the Build it patterns are made on your device. The one time photos are stored on a server is when a site has [private gift links](#private-gift-links) switched on and the maker ticks the box to upload a present.

Do not commit `photos/`, `target/`, `output/` or `.cache/` — they contain personal images and generated likenesses. The repository's `.gitignore` excludes them and the optional import scripts never store credentials.

## License

MIT © Marcus Ball. See [LICENSE](LICENSE).
