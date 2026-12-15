// Unit tests for the site vendor fingerprinting (pure, synthetic HTML).

import { fingerprint } from './fingerprint.js';
let passed=0,failed=0;
function check(name:string,cond:boolean,detail=''){console.log(`${cond?'✅':'❌'} ${name}${cond?'':`  — ${detail}`}`);cond?passed++:failed++}
const fp=(html:string)=>fingerprint({url:'https://example.test',html});
console.log('\n🔎  ProspectSignals — Vendor fingerprint tests\n');console.log('─'.repeat(80));
const toast=fp('<script src="https://www.toasttab.com/static/ordering.js"></script><a href="https://toasttab.com/joes">Order</a>');
check('Toast embed identifies POS at high confidence',toast.pos.some(h=>h.vendor==='Toast'&&h.confidence==='high'),JSON.stringify(toast.all));check('Toast ordering CTA is identified',toast.online_ordering.some(h=>h.vendor==='Toast Online Ordering'));
const wix=fp('<meta name="generator" content="Wix.com Website Builder"><script src="https://static.wixstatic.com/site.js"></script><a href="https://www.doordash.com/store/joes">Delivery</a>');
check('Wix site is identified',wix.website_platform.some(h=>h.vendor==='Wix'&&h.confidence==='high'));check('DoorDash link is delivery/medium',wix.delivery.some(h=>h.vendor==='DoorDash'&&h.confidence==='medium'));
const square=fp('<link href="https://taco-town.square.site/s/order" rel="canonical">');check('*.square.site is Square Online',square.online_ordering.some(h=>h.vendor==='Square Online'&&h.confidence==='high'),JSON.stringify(square.all));
const bento=fp('<script src="https://assets.bentoboxcdn.com/js/app.js"></script><iframe src="https://orders.bentobox.com/tacos"></iframe>');check('BentoBox spans platform and ordering',bento.website_platform.some(h=>h.vendor==='BentoBox')&&bento.online_ordering.some(h=>h.vendor==='BentoBox'));
const ot=fp('<iframe src="https://www.opentable.com/widget/reservation/loader?rid=123"></iframe>');check('OpenTable widget is high confidence',ot.reservations.some(h=>h.vendor==='OpenTable'&&h.confidence==='high'));
const pop=fp('<footer>Website Powered by Popmenu</footer>');check('Powered by Popmenu identifies platform',pop.website_platform.some(h=>h.vendor==='Popmenu'&&h.confidence==='medium'),JSON.stringify(pop.all));
const plain=fp('<!doctype html><h1>Joe’s Diner</h1><p>Breakfast all day.</p>');check('plain HTML returns all-empty',plain.all.length===0&&Object.values(plain).every(v=>v.length===0),JSON.stringify(plain));check('empty HTML returns all-empty without throwing',fp('').all.length===0);
const mixed=fp('<p>We replaced our Toast POS last year.</p><iframe src="https://www.opentable.com/widget/reservation/loader?rid=1"></iframe>');check('prose-only mention is low confidence',mixed.pos.find(h=>h.vendor==='Toast')?.confidence==='low',JSON.stringify(mixed.all));check('real embed outranks prose mention',mixed.all[0]?.vendor==='OpenTable'&&mixed.all[0]?.confidence==='high');
// --- Shift4 / SkyTab -------------------------------------------------------
// Zero hits across the live 104-site corpus, so these are the only proof the
// signature works at all. Written from the real embed shapes: a POS is visible
// on a website only when it also powers the ordering or the checkout.

const skytabOrder = fingerprint({ url: 'https://x.com/', html:
  `<iframe src="https://order.skytab.com/store/dinos-grill"></iframe>` })
check('SkyTab ordering iframe → high', skytabOrder.online_ordering.some(v => v.vendor === 'SkyTab Online Ordering' && v.confidence === 'high'),
  JSON.stringify(skytabOrder.online_ordering))

const skytabPos = fingerprint({ url: 'https://x.com/', html:
  `<script src="https://www.skytab.com/widget.js"></script>` })
check('SkyTab asset → pos/high', skytabPos.pos.some(v => v.vendor === 'SkyTab' && v.confidence === 'high'),
  JSON.stringify(skytabPos.pos))

// i4go is Shift4's hosted tokenization iframe — the strongest Shift4 tell on a
// site that takes cards, and the shape the original signature missed entirely.
const i4go = fingerprint({ url: 'https://x.com/', html:
  `<iframe src="https://checkout.i4go.com/v1/token"></iframe>` })
check('i4go iframe → Shift4 payments/high', i4go.payments.some(v => v.vendor === 'Shift4' && v.confidence === 'high'),
  JSON.stringify(i4go.payments))

const s4link = fingerprint({ url: 'https://x.com/', html:
  `<a href="https://www.shift4payments.com/">Powered by Shift4</a>` })
check('shift4payments link → payments', s4link.payments.some(v => v.vendor === 'Shift4'), JSON.stringify(s4link.payments))

// SkyTab is not an English word, so a prose rule is safe here — unlike Toast.
const skytabProse = fingerprint({ url: 'https://x.com/', html: '<p>We run SkyTab at the counter.</p>' })
check('SkyTab in prose → low, not high', skytabProse.pos.some(v => v.vendor === 'SkyTab' && v.confidence === 'low'),
  JSON.stringify(skytabProse.pos))

const noSkytab = fingerprint({ url: 'https://x.com/', html: '<p>Fresh sky-high tab of oysters</p>' })
check('near-miss prose does not fire SkyTab', !noSkytab.all.some(v => v.vendor.startsWith('SkyTab')), JSON.stringify(noSkytab.all))

console.log('\n'+'─'.repeat(80));console.log(`\n${passed} passed, ${failed} failed\n`);if(failed)process.exit(1);
