// Automatic wallet messages (functions/auto.js + handler wiring). Run: node --test tests/auto.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, copyFileSync } from 'node:fs';

mkdirSync('functions/shared', { recursive: true });
copyFileSync('assets/js/core/loyalty.js', 'functions/shared/loyalty.js');
copyFileSync('assets/js/config.js', 'functions/shared/config.js');
copyFileSync('assets/js/ui/icons.js', 'functions/shared/icons.js');
const L = await import('../functions/shared/loyalty.js');
const { eventMessages, dailyMessages } = await import('../functions/auto.js');
const { createHandler } = await import('../functions/handler.js');

const DAY = 86400000;
const NOW = new Date(2026, 10, 15, 10, 0).getTime();
const BIZ = { name: 'Urban Coffee', lang: 'ar', status: 'active', trialEndsAt: NOW + 9e9, program: { type: 'stamps', goal: 8 },
  tiers: [{ id: 'r', name: 'Regular', nameAr: 'عادي', min: 0 }, { id: 'g', name: 'Gold', nameAr: 'ذهبي', min: 20 }] };
const REWARDS = [{ id: 'free', name: 'Free coffee', nameAr: 'قهوة مجانية', cost: 8, active: true }];
const T = Object.fromEntries(L.defaultTemplates().map((x) => [x.id, { ...x, active: true }]));

test('welcome only once, only when the card is being added, only for new members', () => {
  const card = { firstName: 'مايا', points: 3, lifetimePoints: 3, joinedAt: NOW - DAY };
  const a = eventMessages({ L, card, business: BIZ, rewards: REWARDS, templates: T, now: NOW, adding: true });
  assert.deepEqual(a.messages.map((m) => m.id), ['welcome']);
  assert.match(a.messages[0].body, /مايا.*Urban Coffee.*3\/8/);
  assert.equal(a.auto.welcome, NOW);
  assert.equal(eventMessages({ L, card: { ...card, auto: a.auto }, business: BIZ, rewards: REWARDS, templates: T, now: NOW, adding: true }).messages.length, 0);
  const old = eventMessages({ L, card: { ...card, joinedAt: NOW - 60 * DAY }, business: BIZ, rewards: REWARDS, templates: T, now: NOW, adding: true });
  assert.equal(old.messages.length, 0); assert.equal(old.auto.welcome, NOW);
  assert.equal(eventMessages({ L, card, business: BIZ, rewards: REWARDS, templates: T, now: NOW }).messages.length, 0);
});

test('reward ready when the count goes up; tier up only upwards; first look just remembers', () => {
  const base = { firstName: 'مايا', points: 7, lifetimePoints: 19 };
  const first = eventMessages({ L, card: base, business: BIZ, rewards: REWARDS, templates: T, now: NOW });
  assert.equal(first.messages.length, 0); assert.deepEqual([first.auto.ready, first.auto.tier], [0, 'r']);
  const next = eventMessages({ L, card: { ...base, points: 8, lifetimePoints: 20, auto: first.auto }, business: BIZ, rewards: REWARDS, templates: T, now: NOW });
  assert.deepEqual(next.messages.map((m) => m.id), ['reward_ready', 'tier_up']);
  assert.match(next.messages[0].body, /قهوة مجانية/); assert.match(next.messages[1].body, /ذهبي/);
  const redeemed = eventMessages({ L, card: { ...base, points: 0, lifetimePoints: 20, auto: next.auto }, business: BIZ, rewards: REWARDS, templates: T, now: NOW });
  assert.equal(redeemed.messages.length, 0); assert.equal(redeemed.auto.ready, 0);
  const off = { ...T, reward_ready: { ...T.reward_ready, active: false } };
  assert.equal(eventMessages({ L, card: { ...base, points: 8, auto: first.auto }, business: BIZ, rewards: REWARDS, templates: off, now: NOW }).messages.length, 0);
});

test('birthday once a year and win-back once per absence, both only with consent', () => {
  const card = { firstName: 'Sami', points: 2, lifetimePoints: 2, joinedAt: NOW - 200 * DAY };
  const customer = { marketingConsent: true, birthday: '1990-11-15', lastVisitAt: NOW - 31 * DAY };
  const a = dailyMessages({ L, card, customer, business: BIZ, rewards: REWARDS, templates: T, now: NOW });
  assert.deepEqual(a.messages.map((m) => m.id), ['birthday', 'winback']);
  const again = dailyMessages({ L, card: { ...card, auto: a.auto }, customer, business: BIZ, rewards: REWARDS, templates: T, now: NOW + DAY });
  assert.equal(again.messages.length, 0);
  const back = dailyMessages({ L, card: { ...card, auto: a.auto }, customer: { ...customer, lastVisitAt: NOW + 2 * DAY }, business: BIZ, rewards: REWARDS, templates: T, now: NOW + 40 * DAY });
  assert.deepEqual(back.messages.map((m) => m.id), ['winback']);
  assert.equal(dailyMessages({ L, card, customer: { ...customer, marketingConsent: false }, business: BIZ, rewards: REWARDS, templates: T, now: NOW }).messages.length, 0);
  const t60 = { ...T, winback: { ...T.winback, afterDays: 60 } };
  assert.deepEqual(dailyMessages({ L, card, customer, business: BIZ, rewards: REWARDS, templates: t60, now: NOW }).messages.map((m) => m.id), ['birthday']);
});

// ── Handler wiring ──
function fakeFirestore(docs) {
  const doc = (path) => ({
    async get() { const d = docs[path]; return { exists: !!d, id: path.split('/').pop(), data: () => d }; },
    async set(data, opt) { docs[path] = opt?.merge ? { ...(docs[path] || {}), ...data } : data; },
    async delete() { delete docs[path]; },
  });
  const collection = (path, filters = []) => ({
    where: (f, op, v) => collection(path, [...filters, [f, v]]),
    async get() { return { docs: Object.keys(docs).filter((k) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/') && filters.every(([f, v]) => docs[k][f] === v)).map((k) => ({ id: k.split('/').pop(), data: () => docs[k] })) }; },
  });
  return { doc, collection };
}
const res = () => { const r = { statusCode: 200, headers: {} }; r.set = (k, v) => { r.headers[k] = v; return r; }; r.status = (s) => { r.statusCode = s; return r; }; r.send = (b) => { r.body = b; return r; }; r.json = r.send; r.redirect = (s, u) => { r.statusCode = s; r.location = u; return r; }; return r; };
const CFG = { SITE_URL: 'https://nuqatii.com/', FIREBASE: { projectId: 'p' }, GOOGLE_WALLET: { issuerId: '3388', region: 'europe-west1' } };
const TOKEN = 'tokSami1234567890abcd';

function setup(card, customer = {}) {
  const docs = { 'businesses/urban01': BIZ, 'businesses/urban01/rewards/free': REWARDS[0], [`cards/${TOKEN}`]: { businessId: 'urban01', customerId: 'c1', memberNumber: '100001', ...card },
    'businesses/urban01/customers/c1': { cardToken: TOKEN, ...customer } };
  for (const [id, x] of Object.entries(T)) docs[`businesses/urban01/templates/${id}`] = x;
  const msgs = []; const touched = [];
  const google = { addMessage: async (id, m, notify) => { msgs.push({ id, body: m.body, notify }); return notify ? 'sent' : 'silent'; }, updateObjectIfExists: async () => true, upsertClass: async () => {}, upsertObject: async () => {}, getClass: async () => null, serviceEmail: async () => 'sa@x', signJwt: async () => 'j' };
  const apple = { enabled: () => true, touch: async (t) => { touched.push(t); return 1; }, touchBusiness: async () => 0, route: async (req, r) => r.status(200).send('pkpass') };
  const h = createHandler({ firestore: fakeFirestore(docs), google, config: CFG, L, apple });
  return { docs, msgs, touched, h };
}

test('sync after a purchase sends "reward ready" to both wallets once', async () => {
  const { docs, msgs, touched, h } = setup({ firstName: 'Sami', points: 8, lifetimePoints: 8, walletGoogle: true, walletApple: true, auto: { ready: 0, tier: 'r', welcome: 1 } });
  await h({ method: 'POST', path: '/gwallet/sync', query: { t: TOKEN } }, res());
  assert.equal(msgs.length, 1); assert.equal(msgs[0].notify, true); assert.match(msgs[0].body, /قهوة مجانية/);
  assert.match(docs[`cards/${TOKEN}`].walletMsg.text, /قهوة مجانية/);
  assert.deepEqual(touched, [TOKEN]); assert.equal(docs[`cards/${TOKEN}`].auto.ready, 1);
  await h({ method: 'POST', path: '/gwallet/sync', query: { t: TOKEN } }, res());
  assert.equal(msgs.length, 1);
});

test('adding to Google or Apple Wallet puts the welcome on the new pass', async () => {
  const g = setup({ firstName: 'Sami', points: 0, joinedAt: Date.now() - 1000 });
  const r = res(); await g.h({ method: 'GET', path: '/gwallet/save', query: { t: TOKEN } }, r);
  assert.equal(r.statusCode, 302); assert.equal(g.msgs.length, 1); assert.equal(g.msgs[0].notify, false); assert.match(g.msgs[0].body, /^أهلاً Sami/);
  const a = setup({ firstName: 'Sami', points: 0, joinedAt: Date.now() - 1000 });
  await a.h({ method: 'GET', path: '/gwallet/apple/pass', query: { t: TOKEN } }, res());
  assert.match(a.docs[`cards/${TOKEN}`].walletMsg.text, /^أهلاً Sami/); assert.equal(a.touched.length, 0);
});

test('daily job: birthday to consenting wallet holders; nothing for businesses whose plan ended', async () => {
  const today = new Date(); const bday = `1995-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const s = setup({ firstName: 'Sami', points: 2, walletGoogle: true }, { walletGoogle: true, marketingConsent: true, birthday: bday, lastVisitAt: Date.now() - DAY });
  let out = await s.h.daily();
  assert.deepEqual(out, { businesses: 1, sent: 1 }); assert.match(s.msgs[0].body, /كل عام وأنت بخير Sami/);
  out = await s.h.daily(); assert.equal(out.sent, 0);
  const ended = setup({ firstName: 'Sami', walletGoogle: true }, { walletGoogle: true, marketingConsent: true, birthday: bday });
  ended.docs['businesses/urban01'] = { ...BIZ, status: 'suspended' };
  assert.deepEqual(await ended.h.daily(), { businesses: 0, sent: 0 });
});
