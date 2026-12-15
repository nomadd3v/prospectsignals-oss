// Fingerprints a site's commerce vendors (ordering, reservations, delivery, payments...) from cached HTML and headers.

export interface FingerprintInput { url: string; html: string; headers?: Record<string, string> }
export type VendorCategory = 'pos'|'online_ordering'|'reservations'|'delivery'|'website_platform'|'payments'|'loyalty'|'analytics';
export interface VendorHit { vendor: string; category: VendorCategory; confidence: 'high'|'medium'|'low'; evidence: string[] }
export interface Fingerprint { pos: VendorHit[]; online_ordering: VendorHit[]; reservations: VendorHit[]; delivery: VendorHit[]; website_platform: VendorHit[]; payments: VendorHit[]; loyalty: VendorHit[]; analytics: VendorHit[]; all: VendorHit[] }
type Area = 'asset'|'iframe'|'inline'|'generator'|'poweredBy'|'cookieHeader'|'cta'|'prose';
export interface VendorSignature { vendor: string; category: VendorCategory; confidence: VendorHit['confidence']; matchers: Partial<Record<Area,RegExp[]>> }
const rx=(x:string)=>new RegExp(x,'i');
const domain=(...x:string[])=>rx(`(?:https?:)?//[^\\s"'<>]*(?:${x.join('|').replace(/\./g,'\\.')})(?:[/?:#][^\\s"'<>]*)?`);
const row=(vendor:string,category:VendorCategory,confidence:VendorHit['confidence'],area:Area,...matchers:RegExp[]):VendorSignature=>({vendor,category,confidence,matchers:{[area]:matchers}});
const pos:[string,string[]][]=[
 ['SpotOn',['spoton.com','spotonrestaurant.com']],['Lightspeed',['lightspeedhq.com','lightspeed.app']],['Revel',['revelsystems.com','revelup.com']],
 ['TouchBistro',['touchbistro.com','touchbistro.net']],['Heartland',['heartlandpaymentsystems.com','heartland.us']],['Aloha / NCR',['ncr.com','alohaenterprise.com','ncrvoyix.com']],
 ['Oracle Simphony',['oracleindustry.com','micros.com']],['Focus POS',['focuspos.com']],['Harbortouch',['harbortouch.com']],
 ['Union',['getunion.com']],['PAR Brink',['partech.com','brinkpos.net']],['Cake',['cake.net','trycake.com']],['Lavu',['lavu.com']],['Upserve',['upserve.com','breadcrumb.com']]
];
const ordering:[string,string[]][]=[['MenuDrive',['menudrive.com']],['GloriaFood',['gloriafood.com','order-online.ai']],['Owner.com',['owner.com','owner.app']],['Restaurant Guru',['restaurantguru.com']],['Orders.co',['orders.co']],['HungerRush',['hungerrush.com','ordercounter.com']]];

/** All detection is catalogue-driven; adding a signature never requires fingerprint() changes. */
export const VENDOR_SIGNATURES:VendorSignature[]=[
 row('Toast','pos','high','asset',domain('toasttab.com')),// NOT a bare /\bToast\b/: on a restaurant corpus that matches French toast,
 // avocado toast and Texas toast. Verified against 104 live sites — the bare
 // rule fired on 18 domains, every one of them a breakfast menu, none a Toast
 // customer. Require the product name to be qualified.
 row('Toast','pos','low','prose',rx('\\bToast\\s*(?:POS|Tab|Inc\\b|point[- ]of[- ]sale)|\\bToastTab\\b')),
 row('Toast Online Ordering','online_ordering','high','iframe',domain('toasttab.com')),row('Toast Online Ordering','online_ordering','medium','cta',domain('toasttab.com')),
 row('Toast Loyalty','loyalty','medium','cta',rx('//[^\\s"\']*toasttab\\.com/[^\\s"\']*(?:loyalty|rewards)')),
 row('Square','pos','high','asset',domain('squareup.com','squarecdn.com')),row('Square','pos','low','prose',rx('\\bSquare POS\\b')),
 row('Square Online','online_ordering','high','asset',rx('//[a-z0-9-]+\\.square\\.site(?:/[^\\s"\']*)?')),
 row('Square Payments','payments','high','asset',domain('web.squarecdn.com')),row('Square Payments','payments','medium','cta',rx('//[^\\s"\']*squareup\\.com/(?:gift|pay|store)[^\\s"\']*')),
 row('Square Loyalty','loyalty','medium','cta',rx('//[^\\s"\']*squareup\\.com/[^\\s"\']*(?:gift|loyalty|rewards)[^\\s"\']*')),
 row('Clover','pos','high','asset',domain('clover.com','clover.net')),row('Clover','pos','medium','cta',domain('clover.com','clover.net')),row('Clover','pos','low','prose',rx('\\bClover POS\\b')),
 ...pos.map(([v,ds])=>row(v,'pos','high','asset',domain(...ds))),
 row('ChowNow','online_ordering','high','iframe',domain('chownow.com')),row('ChowNow','online_ordering','high','asset',domain('chownow.com')),row('ChowNow','online_ordering','medium','cta',domain('chownow.com')),
 row('Olo','online_ordering','high','iframe',domain('olo.com','olo.express')),row('Olo','online_ordering','high','asset',domain('olo.com','olo.express')),row('Olo','online_ordering','medium','cta',domain('olo.com','olo.express')),
 row('BentoBox','online_ordering','high','iframe',domain('bentobox.com')),row('BentoBox','online_ordering','medium','cta',domain('bentobox.com')),
 row('BentoBox','website_platform','high','asset',domain('bentobox.com','bentoboxcdn.com')),row('BentoBox','website_platform','medium','poweredBy',rx('Powered by\\s+BentoBox')),
 row('Popmenu','online_ordering','high','iframe',domain('popmenu.com')),row('Popmenu','online_ordering','medium','cta',domain('popmenu.com')),
 row('Popmenu','website_platform','high','asset',domain('popmenu.com','popmenucloud.com')),row('Popmenu','website_platform','medium','poweredBy',rx('Powered by\\s+Popmenu')),
 row('Slice','online_ordering','high','iframe',domain('slicelife.com')),row('Slice','online_ordering','medium','cta',domain('slicelife.com')),
 // Found by probe.ts against the live 104-site corpus, not from a vendor list:
 // these are the ordering hosts real Myrtle Beach independents actually use.
 row('OnlineOrdersNow','online_ordering','high','iframe',domain('onlineordersnow.com')),row('OnlineOrdersNow','online_ordering','medium','cta',domain('onlineordersnow.com')),
 row('SmartOnlineOrder','online_ordering','high','iframe',domain('smartonlineorder.com')),row('SmartOnlineOrder','online_ordering','medium','cta',domain('smartonlineorder.com')),
 row('GoTab','online_ordering','high','asset',domain('gotab.io')),row('GoTab','online_ordering','medium','cta',domain('gotab.io')),
 row('Thanx','loyalty','high','asset',domain('thanx.com')),row('Thanx','online_ordering','medium','cta',rx('//order\\.thanx\\.com[^\\s"\']*')),
 // Shift4 / SkyTab. Zero hits across the 104-site Myrtle Beach corpus — a real
 // absence, not a gap, but the signature was thin enough that it would have
 // missed a live one. A POS only shows up on a website when it also powers the
 // ordering or the checkout, so SkyTab needs its ordering and payment shapes,
 // not just an asset match on the marketing domain.
 //   i4go.com  = Shift4's hosted tokenization iframe (i4Go) — the strongest
 //               Shift4 tell on a site that takes card payments at all.
 //   Harbortouch is Shift4's legacy brand; kept as its own vendor because a
 //               store still calls it that.
 row('SkyTab','pos','high','asset',domain('skytab.com','getskytab.com')),
 row('SkyTab','pos','medium','cta',domain('skytab.com')),
 row('SkyTab','pos','low','prose',rx('\\bSkyTab\\b')),
 row('SkyTab Online Ordering','online_ordering','high','iframe',domain('skytab.com','skytabonline.com')),
 row('SkyTab Online Ordering','online_ordering','medium','cta',rx('//[^\\s"\']*skytab[^\\s"\']*/(?:order|menu)[^\\s"\']*')),
 row('Shift4','payments','high','asset',domain('shift4.com','shift4payments.com','i4go.com')),
 row('Shift4','payments','high','iframe',domain('i4go.com')),
 row('Shift4','payments','medium','cta',domain('shift4.com','shift4payments.com')),
 row('Menufy','online_ordering','high','iframe',domain('menufy.com')),row('Menufy','online_ordering','medium','cta',domain('menufy.com')),row('Beyond Menu','online_ordering','medium','cta',domain('beyondmenu.com')),
 ...ordering.map(([v,ds])=>row(v,'online_ordering','high','asset',domain(...ds))),
 ...[['OpenTable',['opentable.com','opentable.co.uk']],['Resy',['resy.com']],['Tock',['exploretock.com']],['Waitwhile',['waitwhile.com']]] .flatMap(([v,ds])=>[row(v as string,'reservations','high','iframe',domain(...ds as string[])),row(v as string,'reservations','medium','cta',domain(...ds as string[]))]),
 row('OpenTable','reservations','high','asset',domain('opentable.com','opentable.co.uk')),
 row('Yelp Reservations / Waitlist','reservations','high','iframe',rx('//[^\\s"\']*yelp\\.com/[^\\s"\']*(?:reservations|waitlist|widget)')),row('Yelp Reservations / Waitlist','reservations','medium','cta',rx('//[^\\s"\']*yelp\\.com/[^\\s"\']*(?:reservations|waitlist)')),
 row('SevenRooms','reservations','high','asset',domain('sevenrooms.com')),row('SevenRooms','reservations','medium','cta',domain('sevenrooms.com')),
 ...[['DoorDash','doordash.com'],['Uber Eats','ubereats.com'],['Grubhub','grubhub.com'],['Postmates','postmates.com'],['Seamless','seamless.com'],['ezCater','ezcater.com']].map(([v,d])=>row(v,'delivery','medium','cta',domain(d))),
 row('Uber Eats','delivery','medium','cta',domain('order.online')),
 row('Wix','website_platform','high','asset',domain('wixstatic.com','wix.com','wixsite.com')),row('Wix','website_platform','medium','generator',rx('Wix(?:\\.com)? Website Builder')),row('Wix','website_platform','medium','cookieHeader',rx('x-wix-request-id\\s*:')),
 row('Squarespace','website_platform','high','asset',domain('static1.squarespace.com','squarespace.com')),row('Squarespace','website_platform','medium','generator',rx('Squarespace')),
 row('WordPress','website_platform','high','asset',rx('//[^\\s"\']*/wp-(?:content|includes)/[^\\s"\']*')),row('WordPress','website_platform','medium','generator',rx('WordPress(?:\\s+[0-9.]+)?')),
 row('WooCommerce','website_platform','high','asset',rx('//[^\\s"\']*/wp-content/(?:plugins/)?woocommerce[^\\s"\']*')),row('WooCommerce','website_platform','high','inline',rx('woocommerce_params|wc_cart_fragments_params')),
 ...[['Webflow',['webflow.com','website-files.com']],['GoDaddy Website Builder',['godaddysites.com','secureservercdn.net']],['Duda',['duda.co','multiscreensite.com','dudamobile.com']],['Weebly',['weebly.com','editmysite.com']],['Framer',['framerusercontent.com','framer.com']]].map(([v,ds])=>row(v as string,'website_platform','high','asset',domain(...ds as string[]))),
 row('Webflow','website_platform','medium','generator',rx('Webflow')),row('GoDaddy Website Builder','website_platform','medium','generator',rx('GoDaddy Website Builder')),row('Framer','website_platform','medium','generator',rx('Framer')),
 row('Shopify','website_platform','high','asset',domain('cdn.shopify.com','myshopify.com')),row('Shopify','website_platform','high','inline',rx('Shopify\\.|window\\.__st')),row('Shopify','website_platform','medium','cookieHeader',rx('_shopify_[a-z]+=')),
 row('Stripe','payments','high','asset',domain('js.stripe.com')),row('Stripe','payments','high','inline',rx('Stripe\\s*\\(')),
 ...[['PayPal',['paypal.com','paypalobjects.com']],['Braintree',['braintreegateway.com','braintree-api.com']],['Authorize.net',['authorize.net']]].map(([v,ds])=>row(v as string,'payments','high','asset',domain(...ds as string[]))),
 ...[['Punchh',['punchh.com','punchh.io']],['Fivestars',['fivestars.com']],['Mailchimp',['chimpstatic.com','list-manage.com']],['Constant Contact',['constantcontact.com','ctctcdn.com']],['Klaviyo',['klaviyo.com','klaviyo-static.com']],['Marsello',['marsello.com','marsello.io']]].map(([v,ds])=>row(v as string,'loyalty','high','asset',domain(...ds as string[]))),
 row('Mailchimp','loyalty','high','inline',rx('mc_embed_signup|MailchimpSubscribe')),
 row('Google Analytics 4','analytics','high','asset',domain('googletagmanager.com','google-analytics.com')),row('Google Analytics 4','analytics','high','inline',rx('gtag\\s*\\(|G-[A-Z0-9]{6,}')),
 row('Meta Pixel','analytics','high','inline',rx('fbq\\s*\\(')),row('Meta Pixel','analytics','high','asset',domain('connect.facebook.net')),
 row('Hotjar','analytics','high','asset',domain('static.hotjar.com','hotjar.com')),row('Hotjar','analytics','high','inline',rx('hj\\s*\\(')),
 row('Microsoft Clarity','analytics','high','asset',domain('clarity.ms')),row('Microsoft Clarity','analytics','high','inline',rx('clarity\\s*\\('))
];
const cats:VendorCategory[]=['pos','online_ordering','reservations','delivery','website_platform','payments','loyalty','analytics'];
const rank={high:3,medium:2,low:1} as const;
function find(re:RegExp,text:string){const p=new RegExp(re.source,re.flags.includes('g')?re.flags:re.flags+'g'),out:string[]=[];let m:RegExpExecArray|null;while((m=p.exec(text))){const e=m[0].replace(/\s+/g,' ').trim().slice(0,160);if(e)out.push(e);if(!m[0])p.lastIndex++}return out}
function sources(html:string,headers:Record<string,string>):Record<Area,string>{
 const asset:string[]=[],iframe:string[]=[],cta:string[]=[];
 for(const tag of html.matchAll(/<(script|link|iframe|img|a)\b[^>]*>/gi))for(const a of tag[0].matchAll(/\b(src|href)\s*=\s*["']([^"']*)["']/gi)){asset.push(a[2]);if(tag[1].toLowerCase()==='iframe')iframe.push(a[2]);if(tag[1].toLowerCase()==='a'&&a[1].toLowerCase()==='href')cta.push(a[2])}
 const generator=[...html.matchAll(/<meta\b[^>]*\bname\s*=\s*["']generator["'][^>]*>/gi)].map(x=>x[0]);
 const poweredBy=[...html.matchAll(/powered\s+by(?:[^<]|<[^>]+>){0,8}.{0,100}/gi)].map(x=>x[0].replace(/<[^>]*>/g,' '));
 const prose=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ');
 return{asset:asset.join('\n'),iframe:iframe.join('\n'),cta:cta.join('\n'),inline:html,generator:generator.join('\n'),poweredBy:poweredBy.join('\n'),prose,cookieHeader:Object.entries(headers).map(([k,v])=>`${k}: ${v}`).join('\n')}
}
/** Detect commerce vendors on a page from its HTML and response headers. */
export function fingerprint(input:FingerprintInput):Fingerprint{
 const src=sources(typeof input?.html==='string'?input.html:'',input?.headers&&typeof input.headers==='object'?input.headers:{}),hits:VendorHit[]=[];
 for(const rule of VENDOR_SIGNATURES){const evidence=[...new Set(Object.entries(rule.matchers).flatMap(([a,rs])=>(rs??[]).flatMap(re=>find(re,src[a as Area]))))];if(evidence.length)hits.push({vendor:rule.vendor,category:rule.category,confidence:rule.confidence,evidence})}
 const strength=new Map<string,number>();for(const h of hits)strength.set(h.vendor,Math.max(strength.get(h.vendor)??0,rank[h.confidence]));
 const merged=new Map<string,VendorHit>();for(const h of hits){if(h.confidence==='low'&&(strength.get(h.vendor)??1)>1)continue;const k=`${h.category}\0${h.vendor}`,o=merged.get(k);if(!o)merged.set(k,{...h});else{o.confidence=rank[h.confidence]>rank[o.confidence]?h.confidence:o.confidence;o.evidence=[...new Set([...o.evidence,...h.evidence])]}}
 const all=[...merged.values()].sort((a,b)=>rank[b.confidence]-rank[a.confidence]||a.vendor.localeCompare(b.vendor));const grouped=Object.fromEntries(cats.map(c=>[c,all.filter(h=>h.category===c)])) as Omit<Fingerprint,'all'>;return{...grouped,all}
}
