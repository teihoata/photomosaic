/*
 * Site settings, read before the app starts.
 *
 * albumApi: where the Google Photos shared-album proxy lives (see README).
 *   "auto"                    same site, at /api (the Docker image, or nginx). If nothing
 *                             answers there, the app shows the ZIP instructions instead.
 *   "https://name.workers.dev"  a proxy on another address, such as a Cloudflare Worker.
 *   "off"                     never use a proxy.
 */
window.MOSAIC_CONFIG = {
  albumApi: "auto",
};
