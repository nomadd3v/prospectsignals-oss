/**
 * Email verification — local, no paid service.
 *
 * For every email on file (universe.email, civic chamber emails, tracker
 * scraped/verified emails) run: syntax → role/disposable/free-provider flags →
 * MX lookup → SMTP RCPT probe (no mail is sent) → catch-all detection (a random
 * mailbox on the same domain). One SMTP connection per domain at a time, a
 * small global concurrency, and a per-email disk cache under
 * cache/email-verify/ so re-runs are free and quick.
 *
 * Statuses:
 *   invalid_syntax  — not an email
 *   no_mx           — domain has no MX / A record (dead)
 *   undeliverable   — server rejected the mailbox (5xx on RCPT)
 *   deliverable     — server accepted the mailbox and rejected a random one
 *   catch_all       — server accepts anything on the domain (can't confirm)
 *   unknown         — greylisted / blocked / timeout; treat as unverified
 *
 * Usage: npm run verify-emails -- [--input output/emails-on-file.json]
 *        [--out output/emails-verified.csv] [--concurrency 6] [--no-cache]
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { promises as dns } from 'dns';
import net from 'net';
import { stringify } from 'csv-stringify/sync';

const CACHE_DIR = join('cache', 'email-verify');
const HELO = process.env.VERIFY_HELO || 'verifier.example.invalid';
const MAIL_FROM = process.env.VERIFY_MAIL_FROM || 'verify@example.invalid';
const TIMEOUT_MS = 12_000;

export type Status = 'invalid_syntax' | 'no_mx' | 'undeliverable' | 'deliverable' | 'catch_all' | 'unknown';

export interface VerifyResult {
  email: string;
  status: Status;
  domain: string | null;
  mx: string | null;
  role: boolean;
  free_provider: boolean;
  disposable: boolean;
  smtp_code: number | null;
  smtp_message: string | null;
  checked_at: string;
}

const ROLE_LOCAL = /^(info|sales|contact|hello|admin|support|office|marketing|events|catering|orders|reservations|booking|bookings|manager|management|team|staff|hr|jobs|careers|press|media|billing|accounts|accounting|noreply|no-reply|donotreply|webmaster|postmaster|abuse|mail|email|customerservice|service|general|inquiries|enquiries|help)$/i;
const FREE = new Set(['gmail.com','yahoo.com','hotmail.com','outlook.com','aol.com','icloud.com','me.com','live.com','msn.com','comcast.net','att.net','sc.rr.com','bellsouth.net','protonmail.com','ymail.com','verizon.net','earthlink.net','charter.net']);
const DISPOSABLE = new Set(['mailinator.com','guerrillamail.com','10minutemail.com','tempmail.com','yopmail.com','sharklasers.com','trashmail.com','getnada.com','temp-mail.org','dispostable.com']);
const SYNTAX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

// ─── Syntax + flags ──────────────────────────────────────────────────────────
export function classify(email: string): Pick<VerifyResult, 'domain' | 'role' | 'free_provider' | 'disposable'> & { syntaxOk: boolean } {
  const e = email.trim().toLowerCase();
  const ok = SYNTAX.test(e) && !/\.\./.test(e) && !/^\./.test(e) && !/\.@/.test(e);
  const [local, domain] = e.split('@');
  return {
    syntaxOk: ok,
    domain: ok ? domain : null,
    role: ok && ROLE_LOCAL.test(local),
    free_provider: ok && FREE.has(domain),
    disposable: ok && DISPOSABLE.has(domain),
  };
}

// ─── MX ──────────────────────────────────────────────────────────────────────
const mxCache = new Map<string, Promise<string | null>>();
/** Best MX host for a domain, or null. */
export function resolveMx(domain: string): Promise<string | null> {
  if (!mxCache.has(domain)) {
    mxCache.set(domain, (async () => {
      try {
        const mx = await dns.resolveMx(domain);
        if (mx.length) return mx.sort((a, b) => a.priority - b.priority)[0].exchange;
      } catch { /* fall through */ }
      try { const a = await dns.resolve4(domain); if (a.length) return domain; } catch { /* none */ }
      return null;
    })());
  }
  return mxCache.get(domain)!;
}

// ─── SMTP probe ──────────────────────────────────────────────────────────────
interface SmtpReply { code: number; message: string }

/** Probe one or more RCPT addresses on one connection. Returns a reply per rcpt (same order). */
export function smtpProbe(mx: string, rcpts: string[]): Promise<SmtpReply[]> {
  return new Promise((resolve) => {
    const out: SmtpReply[] = [];
    const sock = net.createConnection({ host: mx, port: 25 });
    let buf = '';
    let step = 0; // 0 banner, 1 ehlo, 2 mail, 3.. rcpt
    let done = false;
    const finish = (fallback?: SmtpReply) => {
      if (done) return; done = true;
      try { sock.write('QUIT\r\n'); } catch { /* ignore */ }
      sock.destroy();
      while (out.length < rcpts.length) out.push(fallback ?? { code: 0, message: 'connection closed early' });
      resolve(out);
    };
    const timer = setTimeout(() => finish({ code: 0, message: 'timeout' }), TIMEOUT_MS);
    sock.on('error', (e) => { clearTimeout(timer); finish({ code: 0, message: `socket: ${e.message}` }); });
    sock.on('close', () => { clearTimeout(timer); finish(); });
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      // process complete replies (last line has "NNN " not "NNN-")
      let m: RegExpMatchArray | null;
      while ((m = buf.match(/^([\s\S]*?)(\d{3}) ([^\r\n]*)\r?\n/))) {
        buf = buf.slice(m[0].length);
        const code = Number(m[2]); const message = (m[1] + m[3]).replace(/\r?\n/g, ' ').trim().slice(0, 200);
        if (step === 0) {
          if (code !== 220) return finish({ code, message });
          sock.write(`EHLO ${HELO}\r\n`); step = 1;
        } else if (step === 1) {
          if (code !== 250) { sock.write(`HELO ${HELO}\r\n`); step = 1.5 as any; continue; }
          sock.write(`MAIL FROM:<${MAIL_FROM}>\r\n`); step = 2;
        } else if (step === 1.5) {
          if (code !== 250) return finish({ code, message });
          sock.write(`MAIL FROM:<${MAIL_FROM}>\r\n`); step = 2;
        } else if (step === 2) {
          if (code !== 250) return finish({ code, message });
          sock.write(`RCPT TO:<${rcpts[0]}>\r\n`); step = 3;
        } else {
          out.push({ code, message });
          if (out.length >= rcpts.length) { clearTimeout(timer); return finish(); }
          sock.write(`RCPT TO:<${rcpts[out.length]}>\r\n`);
        }
      }
    });
  });
}

function statusFromCode(code: number): Status {
  if (code >= 250 && code < 260) return 'deliverable';
  if (code >= 500) return 'undeliverable';
  return 'unknown';
}

// ─── Per-domain verification (one connection per domain batch) ──────────────
const catchAllCache = new Map<string, boolean | null>();

const CHUNK = 4;            // RCPTs per connection — big providers 452 / stall past ~5
const CHUNK_PAUSE_MS = 1500; // between connections to the same MX

/** SMTP-verify several addresses on one domain over a single MX connection. */
export async function verifyDomainBatch(domain: string, emails: string[]): Promise<Map<string, Partial<VerifyResult>>> {
  const res = new Map<string, Partial<VerifyResult>>();
  const mx = await resolveMx(domain);
  if (!mx) { for (const e of emails) res.set(e, { status: 'no_mx', mx: null, smtp_code: null, smtp_message: null }); return res; }
  const random = `zq${Date.now().toString(36)}x7k9@${domain}`;
  let catchAll: boolean | null = null;
  for (let i = 0; i < emails.length; i += CHUNK) {
    const chunk = emails.slice(i, i + CHUNK);
    const first = i === 0;
    if (!first) await new Promise((r) => setTimeout(r, CHUNK_PAUSE_MS));
    const replies = await smtpProbe(mx, first ? [...chunk, random] : chunk);
    if (first) {
      const rr = replies[replies.length - 1];
      catchAll = rr.code >= 250 && rr.code < 260 ? true : rr.code >= 500 ? false : null;
      catchAllCache.set(domain, catchAll);
    }
    chunk.forEach((e, j) => {
      const r = replies[j];
      let status = statusFromCode(r.code);
      if (status === 'deliverable' && catchAll === true) status = 'catch_all';
      res.set(e, { status, mx, smtp_code: r.code || null, smtp_message: r.message });
    });
  }
  return res;
}

// ─── Cache ───────────────────────────────────────────────────────────────────
function cachePath(email: string) { return join(CACHE_DIR, email.replace(/[^a-z0-9@._+-]/gi, '_') + '.json'); }
function readCache(email: string): VerifyResult | null {
  const p = cachePath(email); if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; }
}
function writeCache(r: VerifyResult) { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(cachePath(r.email), JSON.stringify(r)); }

// ─── Driver ──────────────────────────────────────────────────────────────────
export async function verifyAll(emails: string[], opts: { concurrency?: number; noCache?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<VerifyResult[]> {
  const concurrency = opts.concurrency ?? 6;
  const results = new Map<string, VerifyResult>();
  const now = new Date().toISOString();
  const byDomain = new Map<string, string[]>();

  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (!opts.noCache) { const c = readCache(email); if (c && c.status !== 'unknown') { results.set(email, c); continue; } }
    const cls = classify(email);
    if (!cls.syntaxOk) { results.set(email, { email, status: 'invalid_syntax', mx: null, smtp_code: null, smtp_message: null, checked_at: now, ...cls }); continue; }
    if (cls.disposable) { results.set(email, { email, status: 'undeliverable', mx: null, smtp_code: null, smtp_message: 'disposable domain', checked_at: now, ...cls }); continue; }
    byDomain.set(cls.domain!, [...(byDomain.get(cls.domain!) ?? []), email]);
  }

  const domains = [...byDomain.keys()];
  let done = 0; const total = domains.length; let idx = 0;
  const worker = async () => {
    while (idx < domains.length) {
      const domain = domains[idx++];
      const list = byDomain.get(domain)!;
      let partial: Map<string, Partial<VerifyResult>>;
      try { partial = await verifyDomainBatch(domain, list); }
      catch (e: any) { partial = new Map(list.map((x) => [x, { status: 'unknown' as Status, mx: null, smtp_code: null, smtp_message: String(e?.message ?? e) }])); }
      for (const email of list) {
        const cls = classify(email);
        const r: VerifyResult = { email, status: 'unknown', mx: null, smtp_code: null, smtp_message: null, checked_at: now, ...cls, ...partial.get(email) } as VerifyResult;
        delete (r as any).syntaxOk;
        results.set(email, r); writeCache(r);
      }
      done++; opts.onProgress?.(done, total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, domains.length) }, worker));
  return emails.map((e) => results.get(e.trim().toLowerCase())!).filter(Boolean);
}

// ─── CLI ─────────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && /verify\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
  const input = arg('--input', 'output/emails-on-file.json');
  const out = arg('--out', 'output/emails-verified.csv');
  const concurrency = Number(arg('--concurrency', '6'));
  const noCache = process.argv.includes('--no-cache');
  const rows: { email: string; sources: string; refs: string }[] = JSON.parse(readFileSync(input, 'utf-8'));
  const t0 = Date.now();
  const results = await verifyAll(rows.map((r) => r.email), {
    concurrency, noCache,
    onProgress: (d, t) => { if (d % 25 === 0 || d === t) process.stderr.write(`  ${d}/${t} domains (${Math.round((Date.now() - t0) / 1000)}s)\n`); },
  });
  const meta = new Map(rows.map((r) => [r.email, r]));
  const outRows = results.map((r) => ({ ...r, sources: meta.get(r.email)?.sources ?? '', refs: meta.get(r.email)?.refs ?? '' }));
  writeFileSync(out, stringify(outRows, { header: true }));
  const tally: Record<string, number> = {};
  for (const r of results) tally[r.status] = (tally[r.status] ?? 0) + 1;
  console.log(`verified ${results.length} emails in ${Math.round((Date.now() - t0) / 1000)}s → ${out}`);
  console.table(tally);
}
