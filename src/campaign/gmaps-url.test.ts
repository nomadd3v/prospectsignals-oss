/**
 * Tests for parseGmapsUrl — pure, no network.
 * Run: npm run test-gmaps
 */
import { parseGmapsUrl, originalSize, isLegibleMenuPhoto } from './gmaps-url.js'

let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`); cond ? passed++ : failed++ }

// A synthetic URL in the shape Maps produces for Sample Chicken Shack — one of the 10
// prospects with no website at all, whose menu exists only on Google.
const SAMPLE_URL = 'https://www.google.com/maps/place/Sample+Chicken+Shack/@33.0000100,-78.0000100,3a,75y,90t/data=!3m8!1e2!3m6!1sSAMPLEIMAGEID0000000000!2e10!3e12!6shttps:%2F%2Flh3.googleusercontent.com%2Fgps-cs-s%2FSAMPLEPHOTOPATH%3Dw195-h150-k-no!7i3300!8i2550!4m7!3m6!1s0x0000000000000001:0x00000000000f4240!8m2!3d33.000020!4d-78.000020!10e9!16s%2Fg%2F11sample000?entry=ttu'

const r = parseGmapsUrl(SAMPLE_URL)
check('name from the /place/ segment', r.name === 'Sample Chicken Shack', String(r.name))
check('feature id captured', r.feature_id === '0x0000000000000001:0x00000000000f4240', String(r.feature_id))
check('CID converted from hex to decimal', r.cid === '1000000', String(r.cid))
check('canonical listing url rebuilt', r.listing_url === 'https://maps.google.com/?cid=1000000', String(r.listing_url))
check('knowledge graph mid', r.mid === '/g/11sample000', String(r.mid))

// !3d/!4d is the LISTING, not the @ camera position.
check('listing lat/lng, not the camera', r.lat === 33.000020 && r.lng === -78.000020, `${r.lat},${r.lng}`)
check('camera position is NOT used', r.lat !== 33.0000100, String(r.lat))

check('native dimensions', r.native_width === 3300 && r.native_height === 2550, `${r.native_width}x${r.native_height}`)
check('thumb preserved as pasted', (r.photo_thumb ?? '').endsWith('=w195-h150-k-no'), String(r.photo_thumb).slice(-30))
check('photo upgraded to original size', (r.photo_url ?? '').endsWith('=s0'), String(r.photo_url).slice(-30))
check('photo host is the image CDN', (r.photo_url ?? '').startsWith('https://lh3.googleusercontent.com/'), String(r.photo_url).slice(0, 40))
check('3300x2550 counts as legible', isLegibleMenuPhoto(r))

// --- size rewriting -----------------------------------------------------
check('=w..-h..-k-no → =s0', originalSize('https://x/img=w195-h150-k-no') === 'https://x/img=s0')
check('=w2048 → =s0', originalSize('https://x/img=w2048') === 'https://x/img=s0')
check('no suffix → append =s0', originalSize('https://x/img') === 'https://x/img=s0')
check('=s0 stays =s0', originalSize('https://x/img=s0') === 'https://x/img=s0')

// --- other shapes -------------------------------------------------------
const cidOnly = parseGmapsUrl('https://maps.google.com/?cid=1000001')
check('cid-only url', cidOnly.cid === '1000001' && cidOnly.photo_url === null, JSON.stringify(cidOnly.cid))

const noPhoto = parseGmapsUrl('https://www.google.com/maps/place/Some+Diner/@33.1,-78.1,17z/data=!4m7!3m6!1s0x1:0x2!8m2!3d33.2!4d-78.2')
check('place url with no photo', noPhoto.name === 'Some Diner' && noPhoto.cid === '2' && noPhoto.photo_url === null)
check('a photo-less ref is not legible', !isLegibleMenuPhoto(noPhoto))

// a small photo is worse than none — OCR on 195x150 invents prices
const small = parseGmapsUrl(SAMPLE_URL.replace('!7i3300!8i2550', '!7i320!8i240'))
check('small native size rejected', !isLegibleMenuPhoto(small), `${small.native_width}x${small.native_height}`)

// --- robustness ---------------------------------------------------------
check('non-google url returns empty', parseGmapsUrl('https://example.com/menu.pdf').cid === null)
check('empty string does not throw', parseGmapsUrl('').name === null)
check('garbage does not throw', parseGmapsUrl('!!!1s0xzz:0xzz!!!').cid === null)

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
