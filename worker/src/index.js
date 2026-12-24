// Raheel Maps password check and phone relay (Cloudflare Worker).
// Holds the Tracerfy key as a secret so it never appears in the public map.
// Answers only the map's own site, and only when the shared passcode is right.
//
// Secrets to set in Cloudflare (Settings > Variables and Secrets):
//   WHITEPAGES_KEY  your Whitepages Pro API key (used first when it is set)
//   TRACERFY_KEY  your Tracerfy API key (used when there is no Whitepages key)
//   PASSCODE      the password you type to open the map
// Plain variables:
//   ALLOWED_ORIGINS  required: the website(s) your map is on, separated by commas (https://yourname.github.io)
//   DAILY_LOOKUPS    optional: most charged lookups allowed per day (50 if not set)
//   TRACERFY_BASE defaults to https://tracerfy.com/v1/api (use https://mock.tracerfy.com/v1/api to test for free)

const MAX_WRONG = 10;                 // wrong passwords allowed per connection
const WINDOW_MS = 15 * 60 * 1000;     // in this much time

const originsOf = env => String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);

// Keeps the counts. One copy handles every request in turn, so parallel requests can't slip past a limit.
export class Guard {
  constructor(state) { this.store = state.storage; }
  async fetch(request) {
    const { op, key, max } = await request.json();
    const now = Date.now();
    let ok = true;
    if (op === 'try') {               // counted before the password is checked, cleared if it was right
      let c = await this.store.get('ip:' + key);
      if (!c || now >= c.until) c = { n: 0, until: now + WINDOW_MS };
      ok = c.n < MAX_WRONG;
      if (ok) { c.n++; await this.store.put('ip:' + key, c); }
      if (!(await this.store.getAlarm())) await this.store.setAlarm(now + 2 * WINDOW_MS);
    } else if (op === 'clear') {
      await this.store.delete('ip:' + key);
    } else if (op === 'spend') {
      let d = await this.store.get('day');
      if (!d || d.key !== key) d = { key, n: 0 };
      ok = d.n < max;
      if (ok) { d.n++; await this.store.put('day', d); }
    } else if (op === 'refund') {
      const d = await this.store.get('day');
      if (d && d.key === key && d.n > 0) { d.n--; await this.store.put('day', d); }
    }
    return Response.json({ ok });
  }
  async alarm() {                     // forget old connections
    const all = await this.store.list({ prefix: 'ip:' }), now = Date.now();
    let left = 0;
    for (const [k, v] of all) { if (now >= v.until) await this.store.delete(k); else left++; }
    if (left) await this.store.setAlarm(now + 2 * WINDOW_MS);
  }
}

async function guard(env, op, key, max) {
  const stub = env.GUARD.get(env.GUARD.idFromName('main'));
  const r = await stub.fetch('https://guard/', { method: 'POST', body: JSON.stringify({ op, key, max }) });
  return (await r.json()).ok;
}
// One IPv6 household can use endless addresses, so count it by its network.
function netOf(ip) {
  if (!ip.includes(':')) return ip || 'unknown';
  const [head, tail] = ip.split('::'), a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).join(':');
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

function cors(origin, allowed) {
  const ok = allowed.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Passcode',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonFor(allowed, body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(origin, allowed) },
  });
}

async function sameText(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Whitepages Pro API. Written to accept small differences in field names, since their data can change.
const listOf = v => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);
const addrText = a => typeof a === 'string' ? a : a ? (a.address || a.full_address || [a.street || a.line1, a.city, a.state_code || a.state, a.zip || a.zipcode].filter(Boolean).join(', ')) : '';
function wpPerson(p, owner) {
  return {
    name: clip(p.name || p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' '), 80),
    owner,
    deceased: p.is_dead === true,
    litigator: false,
    age: '',
    mail: clip(addrText(listOf(p.current_addresses)[0] || (Array.isArray(p.current_addresses) ? p.current_addresses[0] : '')), 160),
    emails: (Array.isArray(p.emails) ? p.emails : []).slice(0, 3).map(e => clip(typeof e === 'string' ? e : e && (e.email || e.address), 120)).filter(Boolean),
    phones: (Array.isArray(p.phones) ? p.phones : []).slice(0, 6).map((ph, i) => ({
      number: String((typeof ph === 'string' ? ph : ph && (ph.number || ph.phone)) ?? '').replace(/\D/g, '').slice(0, 15),
      type: clip(ph && ph.type, 20),
      dnc: false,
      rank: i + 1,
    })).filter(ph => ph.number),
  };
}
async function whitepages(env, q) {
  const base = (env.WHITEPAGES_BASE || 'https://api.whitepages.com').replace(/\/+$/, '');
  const u = new URL(base + (q.name ? '/v1/person' : '/v2/property/'));
  if (q.name) u.searchParams.set('name', q.name);
  u.searchParams.set('street', q.address);
  u.searchParams.set('city', q.city);
  u.searchParams.set('state_code', q.state);
  if (q.zip && !q.name) u.searchParams.set('zipcode', q.zip);
  let r, data;
  try {
    r = await fetch(u, { headers: { 'X-Api-Key': env.WHITEPAGES_KEY, 'Accept': 'application/json' } });
    data = await r.json().catch(() => null);
  } catch { return { error: 'Could not reach Whitepages.', refund: true }; }
  if (r.status === 404) return { persons: [] };
  if (!r.ok) {
    return { refund: true, error: r.status === 401 || r.status === 403 ? 'Whitepages did not accept the key.'
      : r.status === 402 ? 'Your Whitepages searches have run out.'
      : r.status === 429 ? 'Whitepages says the search limit is reached. Try again later.'
      : 'Whitepages answered with an error (' + r.status + ').' };
  }
  let found;
  if (q.name) {
    const list = Array.isArray(data) ? data : listOf(data && (data.results || data.result || data.persons));
    found = list.map(p => wpPerson(p, false));
  } else {
    const d = (data && data.result) || data || {}, own = d.ownership_info || {};
    found = [...listOf(own.person_owners || d.owners).map(p => wpPerson(p, true)), ...listOf(d.residents).map(p => wpPerson(p, false))];
  }
  const seen = new Set();                 // an owner who lives there is listed twice: keep the owner entry
  const persons = found.filter(p => { const k = p.name.toUpperCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; }).slice(0, 12);
  return { persons };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    const allowed = originsOf(env);
    const json = (body, status, o) => jsonFor(allowed, body, status, o);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin, allowed) });
    if (url.pathname === '/' && request.method === 'GET') {
      return json({ ok: true, ready: Boolean((env.WHITEPAGES_KEY || env.TRACERFY_KEY) && env.PASSCODE && env.GUARD && allowed.length) }, 200, origin);
    }
    const isCheck = url.pathname === '/check', isLookup = url.pathname === '/lookup';
    if ((!isCheck && !isLookup) || request.method !== 'POST') return json({ error: 'Not found' }, 404, origin);
    if (!allowed.includes(origin)) return json({ error: 'This relay only answers the Raheel Maps map.' }, 403, origin);
    if (!env.PASSCODE) return json({ error: 'The relay is not set up yet: the password is missing.' }, 503, origin);
    if (!env.GUARD) return json({ error: 'The relay is not set up yet: deploy it with wrangler.toml so its limits are on.' }, 503, origin);
    const pass = request.headers.get('X-Passcode') || '';
    if (!pass) return json({ error: 'Type the password first.' }, 401, origin); // the map asking whether a password is needed
    const net = netOf(request.headers.get('CF-Connecting-IP') || '');
    if (!(await guard(env, 'try', net))) return json({ error: 'Too many wrong passwords. Wait 15 minutes, then try again.' }, 429, origin);
    if (!(await sameText(pass, env.PASSCODE))) return json({ error: 'Wrong password.' }, 401, origin);
    await guard(env, 'clear', net);
    if (isCheck) return json({ ok: true }, 200, origin);
    if (!env.WHITEPAGES_KEY && !env.TRACERFY_KEY) return json({ error: 'Phone lookup is not set up yet: add a Whitepages or Tracerfy key.' }, 503, origin);

    let body;
    try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400, origin); }
    const address = clip(body.address, 120), city = clip(body.city, 60), state = clip(body.state || 'GA', 2).toUpperCase(), zip = clip(body.zip, 10);
    const first_name = clip(body.first_name, 40), last_name = clip(body.last_name, 40);
    const byName = Boolean(first_name && last_name);
    if (!address || !city || !/^[A-Z]{2}$/.test(state)) return json({ error: 'Street address, city and state are needed.' }, 400, origin);

    const max = env.DAILY_LOOKUPS ? Math.max(0, Number(env.DAILY_LOOKUPS) || 0) : 50, day = today();
    if (!(await guard(env, 'spend', day, max))) return json({ error: 'Today\u2019s limit of ' + max + ' lookups is used up. It resets at midnight.' }, 429, origin);

    if (env.WHITEPAGES_KEY) {
      const w = await whitepages(env, { address, city, state, zip, name: byName ? first_name + ' ' + last_name : '' });
      if (w.refund) await guard(env, 'refund', day);
      if (w.error) return json({ error: w.error }, 502, origin);
      return json({ hit: w.persons.length > 0, source: 'Whitepages', persons: w.persons }, 200, origin);
    }

    const base = (env.TRACERFY_BASE || 'https://tracerfy.com/v1/api').replace(/\/+$/, '');
    let r, data;
    try {
      r = await fetch(base + '/trace/lookup/', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + env.TRACERFY_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, city, state, ...(zip ? { zip } : {}), ...(byName ? { first_name, last_name, find_owner: false } : { find_owner: true }) }),
      });
      data = (await r.json().catch(() => null)) || {};
    } catch {
      return json({ error: 'Could not reach Tracerfy.' }, 502, origin);
    }
    if (!r.ok) {
      await guard(env, 'refund', day);
      const msg = r.status === 401 || r.status === 403 ? 'Tracerfy did not accept the key.'
        : r.status === 402 ? 'Your Tracerfy credits have run out.'
        : r.status === 429 ? 'Too many lookups at once. Try again in a minute.'
        : 'Tracerfy answered with an error (' + r.status + ').';
      return json({ error: msg }, 502, origin);
    }

    if (data.hit === false) await guard(env, 'refund', day); // not charged, so not counted

    // Send back only what the map shows.
    const persons = (Array.isArray(data.persons) ? data.persons : []).slice(0, 12).map(p => ({
      name: clip(p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' '), 80),
      owner: p.property_owner === true,
      deceased: p.deceased === true,
      litigator: p.litigator === true,
      age: clip(p.age, 4),
      mail: p.mailing_address && typeof p.mailing_address === 'object'
        ? [p.mailing_address.street, p.mailing_address.city, p.mailing_address.state, p.mailing_address.zip].map(v => clip(v, 80)).filter(Boolean).join(', ')
        : '',
      emails: (Array.isArray(p.emails) ? p.emails : []).slice(0, 3).map(e => clip(e && e.email, 120)).filter(Boolean),
      phones: (Array.isArray(p.phones) ? p.phones : []).slice(0, 6).map(ph => ({
        number: String(ph.number ?? '').replace(/\D/g, '').slice(0, 15),
        type: clip(ph.type, 20),
        dnc: ph.dnc === true,
        rank: Number(ph.rank) || 0,
      })).filter(ph => ph.number),
    }));
    return json({ hit: data.hit === true, source: 'Tracerfy', persons }, 200, origin);
  },
};
