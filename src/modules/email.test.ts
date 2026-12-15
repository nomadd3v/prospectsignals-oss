/**
 * Tests for Module 4 (email / Hunter) — pure logic, no network.
 *
 * Run with: npm run test-email
 *
 * Covers ownDomain extraction (www strip, social/aggregator/ordering/builder
 * denylist incl. subdomains) and scoreEmail ranking (decision-maker > named
 * person > personal > confidence; generic catch-all last; empty → none).
 */

import { ownDomain, scoreEmail } from './email.js';
import type { OutscraperRow } from '../types/index.js';
import type { HunterResult, HunterEmail } from '../utils/hunter.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

function row(extra: Partial<OutscraperRow>): OutscraperRow {
  return { name: 'Test', ...extra };
}

function email(e: Partial<HunterEmail>): HunterEmail {
  return {
    value: e.value ?? 'x@example.com',
    type: e.type ?? null,
    confidence: e.confidence ?? null,
    first_name: e.first_name ?? null,
    last_name: e.last_name ?? null,
    position: e.position ?? null,
  };
}

function result(emails: HunterEmail[]): HunterResult {
  return { domain: 'example.com', organization: null, emails };
}

console.log('\n📧  ProspectSignals — Email (Hunter) tests\n');
console.log('─'.repeat(80));

// ── ownDomain ──
check('plain domain', ownDomain(row({ website: 'https://joesdiner.com' })) === 'joesdiner.com');
check('strips www', ownDomain(row({ website: 'http://www.joesdiner.com/menu' })) === 'joesdiner.com');
check('no scheme', ownDomain(row({ website: 'joesdiner.com' })) === 'joesdiner.com');
check('reads site fallback', ownDomain(row({ site: 'https://joesdiner.com' })) === 'joesdiner.com');
check('empty → null', ownDomain(row({ website: '' })) === null);
check('rejects facebook', ownDomain(row({ website: 'https://www.facebook.com/JoesDiner' })) === null);
check('rejects toasttab (ordering)', ownDomain(row({ website: 'https://www.toasttab.com/joes' })) === null);
check('rejects opentable', ownDomain(row({ website: 'https://opentable.com/joes' })) === null);
check('rejects wixsite subdomain', ownDomain(row({ website: 'https://joes.wixsite.com/diner' })) === null);
check('keeps real subdomain on own domain', ownDomain(row({ website: 'https://order.joesdiner.com' })) === 'order.joesdiner.com');

// ── scoreEmail ranking ──
const ownerWins = scoreEmail(result([
  email({ value: 'info@joes.example', type: 'generic', confidence: 95 }),
  email({ value: 'jane@joes.example', type: 'personal', confidence: 70, first_name: 'Jane', last_name: 'Doe', position: 'Owner' }),
]));
check('decision-maker beats high-confidence generic', ownerWins.hn_email === 'jane@joes.example', ownerWins.hn_email ?? 'null');
check('  surfaces contact name', ownerWins.hn_contact_name === 'Jane Doe', ownerWins.hn_contact_name ?? 'null');
check('  surfaces position', ownerWins.hn_contact_position === 'Owner');
check('  data source hunter', ownerWins.hn_data_source === 'hunter');
check('  counts emails found', ownerWins.hn_emails_found === 2);

const personalOverGeneric = scoreEmail(result([
  email({ value: 'hello@joes.example', type: 'generic', confidence: 99 }),
  email({ value: 'mike@joes.example', type: 'personal', confidence: 60, first_name: 'Mike' }),
]));
check('named personal beats generic catch-all', personalOverGeneric.hn_email === 'mike@joes.example', personalOverGeneric.hn_email ?? 'null');

const genericFallback = scoreEmail(result([
  email({ value: 'info@joes.example', type: 'generic', confidence: 80 }),
]));
check('generic is used when only option', genericFallback.hn_email === 'info@joes.example');
check('  generic type reported', genericFallback.hn_email_type === 'generic');

const none = scoreEmail(result([]));
check('no emails → none', none.hn_data_source === 'none' && none.hn_email === null);
check('  emails_found 0 (ran, found nothing)', none.hn_emails_found === 0);
check('undefined result → none', scoreEmail(undefined).hn_data_source === 'none');

console.log('\n' + '─'.repeat(80));
console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
