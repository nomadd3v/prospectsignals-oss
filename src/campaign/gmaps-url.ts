/**
 * Pulls the useful parts out of a pasted Google Maps URL.
 *
 * The 21 prospects blocked on a menu mostly have no website — but their menu is
 * on their Google listing.
 *
 * CORRECTION (2026-09-03): Google DOES publish a structured menu — a Menu tab
 * with sections, item names, prices and descriptions, plus an attribution line
 * naming who provides it ("Menu — Provided by Toast Local"). The empty
 * `menu_link` column on our 2,524 enriched rows means Outscraper's basic
 * maps/search-v3 does not return it, NOT that Google lacks one. Photos are the
 * fallback for listings without a structured menu, not the primary path.
 *
 * Scraping Maps is robots-disallowed, so an operator pasting what they see is
 * the honest route: they navigate, we parse.
 *
 * Everything below comes out of the URL itself. No network, no scraping.
 *
 *   !1s0x<hex>:0x<hex>   feature id; the second half is the CID in hex
 *   !16s/g/<mid>         Knowledge Graph id
 *   !3d<lat>!4d<lng>     the listing's coordinates
 *   !6s<https://lh3...>  the photo, at whatever size the UI happened to use
 *   !7i<w>!8i<h>         the photo's NATIVE pixel dimensions
 *
 * The size suffix is the point: `=w195-h150-k-no` is a thumbnail, `=s0` returns
 * the original. On the first real example that was 195x150 vs 3300x2550 — the
 * difference between something OCR cannot read and a legible priced menu.
 */

export interface GmapsRef {
  name: string | null
  cid: string | null          // decimal, for maps.google.com/?cid=
  feature_id: string | null   // 0x…:0x… as it appears in the URL
  mid: string | null          // /g/… Knowledge Graph id
  lat: number | null
  lng: number | null
  photo_url: string | null    // ORIGINAL resolution
  photo_thumb: string | null  // as pasted, for a preview
  native_width: number | null
  native_height: number | null
  listing_url: string | null  // canonical, rebuilt from the cid
}

/** `=w195-h150-k-no`, `=s0`, `=w2048` … the trailing size directive. */
const SIZE_SUFFIX = /=(?:[swh]\d+|[a-z]+)(?:-[a-z0-9]+)*$/i

/** Google's image CDN serves the original at `=s0`. */
export function originalSize(photoUrl: string): string {
  return `${photoUrl.replace(SIZE_SUFFIX, '')}=s0`
}

/** Pure: pull name, ids, coordinates and photo out of a pasted Maps URL. */
export function parseGmapsUrl(input: string): GmapsRef {
  const out: GmapsRef = {
    name: null, cid: null, feature_id: null, mid: null, lat: null, lng: null,
    photo_url: null, photo_thumb: null, native_width: null, native_height: null,
    listing_url: null,
  }
  if (!input || !/google\.[a-z.]+\/maps|maps\.google\./i.test(input)) return out

  let url = input.trim()
  let dec = url
  try { dec = decodeURIComponent(url) } catch { /* keep the raw form */ }

  const nm = /maps\/place\/([^/@?]+)/.exec(url)
  if (nm) { try { out.name = decodeURIComponent(nm[1]).replace(/\+/g, ' ') } catch { out.name = nm[1].replace(/\+/g, ' ') } }

  const feat = /!1s(0x[0-9a-f]+):(0x[0-9a-f]+)/i.exec(dec)
  if (feat) {
    out.feature_id = `${feat[1]}:${feat[2]}`
    try { out.cid = BigInt(feat[2]).toString() } catch { /* malformed hex */ }
  }
  // a listing can also be linked by cid directly
  if (!out.cid) {
    const c = /[?&]cid=(\d+)/.exec(dec)
    if (c) out.cid = c[1]
  }
  if (out.cid) out.listing_url = `https://maps.google.com/?cid=${out.cid}`

  const mid = /!16s(%2Fg%2F[a-z0-9]+|\/g\/[a-z0-9]+)/i.exec(dec)
  if (mid) { try { out.mid = decodeURIComponent(mid[1]) } catch { out.mid = mid[1] } }

  // !3d/!4d is the LISTING's position; the @lat,lng in the path is the camera,
  // which for a photo view is offset from the business.
  const ll = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(dec)
  if (ll) { out.lat = parseFloat(ll[1]); out.lng = parseFloat(ll[2]) }

  const ph = /!6s(https?:\/\/[^!]+)/.exec(dec)
  if (ph) {
    const raw = ph[1].replace(/[)\]}'"]+$/, '')
    out.photo_thumb = raw
    out.photo_url = originalSize(raw)
  }
  const w = /!7i(\d+)/.exec(dec), h = /!8i(\d+)/.exec(dec)
  if (w) out.native_width = parseInt(w[1], 10)
  if (h) out.native_height = parseInt(h[1], 10)

  return out
}

/** Big enough for a menu to be readable? Below this, OCR is guesswork. */
export function isLegibleMenuPhoto(ref: GmapsRef): boolean {
  return !!(ref.photo_url && (ref.native_width ?? 0) >= 1000 && (ref.native_height ?? 0) >= 700)
}
