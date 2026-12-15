/**
 * Tests for probe() — pure logic, no files, no network.
 * Run with: npm run test-probe
 */
import { probe } from './probe.js'
import type { CachedPage } from '../campaign/crawl.js'

let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`); cond ? passed++ : failed++ }

const page = (html: string, url = 'https://example.com/'): CachedPage => ({
  domain: 'example.com', url, final_url: url, status: 200, headers: {}, html, bytes: html.length, depth: 0, fetched_at: '2026-09-02T00:00:00Z',
})

// PDF menu + phone → likely-none
const pdfPhone = probe({ domain: 'example.com', pages: [page(`
  <a href="/menus/dinner-menu.pdf">Dinner Menu</a>
  <a href="/menus/lunch.pdf">Lunch Menu</a>
  <p>Call ahead for takeout: (202) 555-0100</p>`)] })
check('PDF menu + call-ahead → likely-none', pdfPhone.verdict === 'likely-none', pdfPhone.verdict)
check('pdf_menu_only set', pdfPhone.signals.pdf_menu_only && pdfPhone.signals.call_to_order)

// unknown off-domain ordering host → ordering-elsewhere, host captured
const offdomain = probe({ domain: 'example.com', pages: [page(`
  <a href="https://order.someunknownvendor.io/example">Order Online</a>`)] })
check('unknown off-domain CTA → ordering-elsewhere', offdomain.verdict === 'ordering-elsewhere', offdomain.verdict)
check('unknown host captured', offdomain.ordering_targets.includes('order.someunknownvendor.io'), JSON.stringify(offdomain.ordering_targets))

// a KNOWN vendor must not be reported as a new target
const known = probe({ domain: 'example.com', pages: [page(`
  <a href="https://order.toasttab.com/online/example">Order Online</a>`)] })
check('known vendor not listed as a new target', !known.ordering_targets.includes('order.toasttab.com'), JSON.stringify(known.ordering_targets))
check('known vendor still marks off-domain ordering', known.signals.offdomain_order)

// call-ahead prose alone, no menu links
const callOnly = probe({ domain: 'example.com', pages: [page('<p>Phone orders welcome — please call.</p>')] })
check('call-to-order alone → likely-none', callOnly.verdict === 'likely-none', callOnly.verdict)

// on-domain checkout → not greenfield
const cart = probe({ domain: 'example.com', pages: [page(`
  <a href="/menus/menu.pdf">Menu</a><p>call ahead</p>
  <button class="add-to-cart">Add to cart</button>`)] })
check('on-domain cart blocks likely-none', cart.verdict !== 'likely-none' && cart.signals.ecommerce_form, cart.verdict)

// /reorder-gift-cards is not an ordering CTA
const reorder = probe({ domain: 'example.com', pages: [page(`
  <a href="https://shop.example.net/reorder-gift-cards">Reorder gift cards</a>
  <a href="/menus/menu.pdf">Menu</a><p>call ahead to order</p>`)] })
check('reorder-gift-cards is not an ordering CTA', !reorder.signals.order_cta, JSON.stringify(reorder.signals))
check('...so it still reads likely-none', reorder.verdict === 'likely-none', reorder.verdict)

// ordering via their Facebook page
const social = probe({ domain: 'example.com', pages: [page('<a href="https://www.facebook.com/exampleeats/">Order Now</a>')], socials: { facebook: 'https://www.facebook.com/exampleeats/' } })
check('facebook ordering → ordering-elsewhere', social.verdict === 'ordering-elsewhere' && social.signals.social_order, social.verdict)

// a live site with an on-domain order page and no other signal
const inconclusive = probe({ domain: 'example.com', pages: [page('<a href="/order">Order Online</a><a href="/menu">Menu</a>')] })
check('on-domain ordering, nothing else → inconclusive', inconclusive.verdict === 'inconclusive', inconclusive.verdict)

// robustness
const empty = probe({ domain: 'example.com', pages: [] })
check('empty pages does not throw', empty.verdict === 'inconclusive' && empty.evidence.length === 0)
check('garbage html does not throw', probe({ domain: 'x.com', pages: [page('<<<>>><a href=')] }).verdict === 'inconclusive')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
