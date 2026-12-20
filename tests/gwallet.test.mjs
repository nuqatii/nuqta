// Google Wallet function tests (no network). Run: npm --prefix functions install && node --test tests/gwallet.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, copyFileSync } from 'node:fs';
import { generateKeyPairSync, createVerify } from 'node:crypto';

mkdirSync('functions/shared', { recursive: true });
copyFileSync('assets/js/core/loyalty.js', 'functions/shared/loyalty.js');
copyFileSync('assets/js/config.js', 'functions/shared/config.js');
copyFileSync('assets/js/ui/icons.js', 'functions/shared/icons.js');

const { buildClass, buildObject, objectIdFor } = await import('../functions/pass.js');
const { createHandler } = await import('../functions/handler.js');
const { createGoogle } = await import('../functions/google.js');
const { GoogleAuth } = await import('../functions/node_modules/google-auth-library/build/src/index.js');

const ISS = '3388000000022222222';
const BIZ = { name: 'Urban Coffee', lang: 'ar', currency: 'SYP', colors: { bg: '#3B2A20' }, design: { programName: 'Coffee Club', programNameAr: 'نادي القهوة' }, designVersion: 3,
  program: { type: 'stamps', goal: 8 }, tiers: [{ id: 'r', name: 'Regular', nameAr: 'عادي', min: 0 }, { id: 'g', name: 'Gold', nameAr: 'ذهبي', min: 20 }],
  logo: 'data:image/png;base64,' + Buffer.from('PNGDATA').toString('base64') };
const REWARDS = [{ id: 'free', cost: 8, active: true }, { id: 'old', cost: 2, active: false }];
const TOKEN = 'demoMayaCoffee3Hn8Vd5Rk2Wq';
const CARD = { businessId: 'urban01', customerId: 'cust_maya', memberNumber: '100007', qrValue: 'NQMAYA2026', firstName: 'مايا', points: 19, lifetimePoints: 23 };

test('stamp card pass shows progress, rewards ready, tier and a link back', () => {
  const o = buildObject({ issuerId: ISS, token: TOKEN, card: CARD, business: BIZ, rewards: REWARDS, siteUrl: 'https://x.io/nuqta/' });
  assert.equal(o.id, `${ISS}.card_urban01_cust_maya`);
  assert.equal(o.classId, `${ISS}.biz_urban01`);
  assert.deepEqual(o.loyaltyPoints.balance, { string: '3/8' });
  assert.equal(o.loyaltyPoints.localizedLabel.defaultValue.language, 'ar');
  assert.deepEqual(o.secondaryLoyaltyPoints.balance, { int: 2 });
  assert.equal(o.barcode.value, 'NQMAYA2026');
  assert.equal(o.textModulesData[0].body, 'ذهبي');
  assert.equal(o.linksModuleData.uris[0].uri, `https://x.io/nuqta/rewards.html?c=${TOKEN}`);
  const h = buildObject({ issuerId: ISS, token: TOKEN, card: CARD, business: BIZ, rewards: REWARDS, siteUrl: 'https://x.io/', heroUrl: (st) => `img?p=${st.progress}&g=${st.goal}&r=${st.ready}` });
  assert.equal(h.heroImage.sourceUri.uri, 'img?p=3&g=8&r=2');
});

test('stamp image renders as a PNG for every grid size', async () => {
  const { stampsPng } = await import('../functions/stamps.js');
  for (const goal of [2, 6, 10, 20]) {
    const png = Buffer.from(await stampsPng({ business: BIZ, progress: goal - 1, goal, ready: 1 }));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), 1032);
    assert.equal(png.readUInt32BE(20), 336);
  }
});

test('points and spend programs show a number; deleted cards go inactive and anonymous', () => {
  const pts = buildObject({ issuerId: ISS, token: TOKEN, card: { ...CARD, points: 640 }, business: { ...BIZ, lang: 'en', program: { type: 'points' }, tiers: [] }, rewards: [{ cost: 500, active: true }, { cost: 1000, active: true }], siteUrl: 'https://x.io/' });
  assert.deepEqual(pts.loyaltyPoints.balance, { int: 640 });
  assert.equal(pts.loyaltyPoints.label, 'Points');
  assert.deepEqual(pts.secondaryLoyaltyPoints.balance, { int: 1 });
  assert.equal(pts.textModulesData.length, 0);
  const spend = buildObject({ issuerId: ISS, token: TOKEN, card: CARD, business: { ...BIZ, lang: 'en', program: { type: 'spend' } }, rewards: [], siteUrl: 'https://x.io/' });
  assert.equal(spend.loyaltyPoints.label, 'Spent (SYP)');
  const gone = buildObject({ issuerId: ISS, token: TOKEN, card: { ...CARD, deleted: true }, business: BIZ, rewards: REWARDS, siteUrl: 'https://x.io/' });
  assert.equal(gone.state, 'INACTIVE');
  assert.equal(gone.accountName, '');
  assert.equal(gone.linksModuleData.uris.length, 0);
});

test('class carries brand colour, both program names and a versioned logo url', () => {
  const c = buildClass({ issuerId: ISS, bid: 'urban01', business: BIZ, logoUrl: 'https://fn/logo?b=urban01&v=3' });
  assert.equal(c.hexBackgroundColor, '#3B2A20');
  assert.equal(c.programName, 'نادي القهوة');
  assert.deepEqual(c.localizedProgramName.translatedValues, [{ language: 'en', value: 'Coffee Club' }]);
  assert.equal(c.reviewStatus, 'UNDER_REVIEW');
  assert.equal(buildClass({ issuerId: ISS, bid: 'b', business: { ...BIZ, colors: { bg: 'red' } }, logoUrl: 'u' }).hexBackgroundColor, '#0F6E5C');
});

test('save-link JWT is RS256 and verifies with the service account key', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const auth = new GoogleAuth({ credentials: { client_email: 'wallet@p.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) } });
  const G = createGoogle({ auth });
  assert.equal(await G.serviceEmail(), 'wallet@p.iam.gserviceaccount.com');
  const jwt = await G.signJwt({ iss: 'wallet@p.iam.gserviceaccount.com', aud: 'google', typ: 'savetowallet', payload: { loyaltyObjects: [{ id: 'x' }] } });
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  assert.equal(JSON.parse(Buffer.from(b, 'base64url')).typ, 'savetowallet');
  const v = createVerify('RSA-SHA256'); v.update(`${h}.${b}`);
  assert.ok(v.verify(publicKey, Buffer.from(s, 'base64url')));
});

// ── Handler with fake Firestore + fake Google ─────────────
function fakeFirestore(docs) {
  const doc = (path) => ({
    async get() { const d = docs[path]; return { exists: !!d, id: path.split('/').pop(), data: () => d }; },
    async set(data, opt) { docs[path] = opt?.merge ? { ...(docs[path] || {}), ...data } : data; },
  });
  const collection = (path) => ({ async get() { return { docs: Object.keys(docs).filter((k) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/')).map((k) => ({ id: k.split('/').pop(), data: () => docs[k] })) }; } });
  return { doc, collection };
}
function fakeGoogle() {
  const store = { classes: {}, objects: {}, calls: [] };
  return Object.assign(store, {
    async getClass(id) { return store.classes[id] || null; },
    async upsertClass(c) { store.calls.push(['class', c.id]); store.classes[c.id] = c; },
    async getObject(id) { return store.objects[id] || null; },
    async upsertObject(o) { store.calls.push(['object', o.id]); store.objects[o.id] = o; },
    async updateObjectIfExists(o) { if (!store.objects[o.id]) return false; store.calls.push(['update', o.id]); store.objects[o.id] = o; return true; },
    async serviceEmail() { return 'sa@x'; },
    async signJwt(claims) { store.claims = claims; return 'h.b.s'; },
  });
}
function fakeRes() {
  const r = { headers: {}, statusCode: 200 };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  r.status = (s) => { r.statusCode = s; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.redirect = (s, u) => { r.statusCode = s; r.location = u; return r; };
  return r;
}
const CFG = { SITE_URL: 'https://nuqatii.github.io/nuqta/', FIREBASE: { projectId: 'nuqati-39894' }, GOOGLE_WALLET: { issuerId: ISS, region: 'europe-west1' } };
const call = (h, path, query) => { const res = fakeRes(); return h({ method: 'GET', path, query }, res).then(() => res); };

test('save creates class + object, marks the card, and redirects to Google', async () => {
  const docs = { [`cards/${TOKEN}`]: CARD, 'businesses/urban01': BIZ, 'businesses/urban01/rewards/free': REWARDS[0], 'businesses/urban01/customers/cust_maya': { firstName: 'Maya' } };
  const g = fakeGoogle();
  const h = createHandler({ firestore: fakeFirestore(docs), google: g, config: CFG });
  const res = await call(h, '/gwallet/save', { t: TOKEN });
  assert.equal(res.statusCode, 302);
  assert.equal(res.location, 'https://pay.google.com/gp/v/save/h.b.s');
  assert.deepEqual(g.calls.map((c) => c[0]), ['class', 'object']);
  assert.equal(g.classes[`${ISS}.biz_urban01`].programLogo.sourceUri.uri, 'https://europe-west1-nuqati-39894.cloudfunctions.net/gwallet/logo?b=urban01&v=3');
  assert.deepEqual(g.claims.origins, ['https://nuqatii.github.io']);
  assert.deepEqual(g.claims.payload.loyaltyObjects, [{ id: objectIdFor(ISS, CARD) }]);
  assert.equal(docs[`cards/${TOKEN}`].walletGoogle, true);
  assert.equal(docs['businesses/urban01/customers/cust_maya'].walletGoogle, true);

  // After a purchase the site pings sync and the saved pass is updated.
  docs[`cards/${TOKEN}`].points = 25;
  const s = await call(h, '/gwallet/sync', { t: TOKEN });
  assert.equal(s.statusCode, 204);
  assert.deepEqual(g.objects[objectIdFor(ISS, CARD)].loyaltyPoints.balance, { string: '1/8' });
  assert.deepEqual(g.objects[objectIdFor(ISS, CARD)].secondaryLoyaltyPoints.balance, { int: 3 });

  // Design change refreshes the class.
  docs['businesses/urban01'] = { ...BIZ, name: 'Urban Coffee Co' };
  await call(h, '/gwallet/sync', { b: 'urban01' });
  assert.equal(g.classes[`${ISS}.biz_urban01`].issuerName, 'Urban Coffee Co');
  assert.match(g.objects[objectIdFor(ISS, CARD)].heroImage.sourceUri.uri, /\/gwallet\/stamps\?b=urban01&p=1&g=8&r=1&v=3$/);
  const img = await call(h, '/gwallet/stamps', { b: 'urban01', p: '1', g: '8', r: '1' });
  assert.equal(img.headers['Content-Type'], 'image/png');
  assert.equal((await call(h, '/gwallet/stamps', { b: 'urban01', p: '9', g: '8', r: '1' })).statusCode, 404);
});

test('sync never creates passes; bad tokens and deleted cards are refused; logo is served', async () => {
  const docs = { [`cards/${TOKEN}`]: CARD, 'businesses/urban01': BIZ, ['cards/deletedCardToken000000']: { ...CARD, deleted: true } };
  const g = fakeGoogle();
  const h = createHandler({ firestore: fakeFirestore(docs), google: g, config: CFG });
  assert.equal((await call(h, '/gwallet/sync', { t: TOKEN })).statusCode, 204);
  assert.equal(g.calls.length, 0, 'card not in wallet → nothing sent to Google');
  assert.equal((await call(h, '/gwallet/sync', { b: 'urban01' })).statusCode, 204);
  assert.equal(g.calls.length, 0, 'no class yet → nothing sent');
  assert.equal((await call(h, '/gwallet/save', { t: '../../etc' })).statusCode, 404);
  assert.equal((await call(h, '/gwallet/save', { t: 'deletedCardToken000000' })).statusCode, 404);
  const logo = await call(h, '/gwallet/logo', { b: 'urban01' });
  assert.equal(logo.headers['Content-Type'], 'image/png');
  assert.equal(String(logo.body), 'PNGDATA');
  const none = await call(h, '/gwallet/logo', { b: 'nologo1' });
  assert.equal(none.location, 'https://nuqatii.github.io/nuqta/assets/img/icon-512.png');
  const off = createHandler({ firestore: fakeFirestore(docs), google: g, config: { ...CFG, GOOGLE_WALLET: { issuerId: '', region: 'x' } } });
  assert.equal((await call(off, '/gwallet/save', { t: TOKEN })).statusCode, 503);
});

test('class carries up to 10 shop locations for nearby notifications', async () => {
  const { merchantLocations } = await import('../functions/pass.js');
  const locs = [{ lat: 33.5138, lng: 36.2765 }, { lat: null, lng: null }, { lat: 0, lng: 0 }, ...Array.from({ length: 12 }, (_, i) => ({ lat: 33 + i / 100, lng: 36 }))];
  const m = merchantLocations(locs);
  assert.equal(m.length, 10);
  assert.deepEqual(m[0], { latitude: 33.5138, longitude: 36.2765 });
  const c = buildClass({ issuerId: ISS, bid: 'b1', business: BIZ, logoUrl: 'u', locations: [{ lat: 33.5, lng: 36.3 }] });
  assert.deepEqual(c.merchantLocations, [{ latitude: 33.5, longitude: 36.3 }]);
});

test('campaign messages: only signed-in marketers, only wallet holders, quota falls back to silent', async () => {
  const L = await import('../functions/shared/loyalty.js');
  const docs = {
    'businesses/urban01': { ...BIZ, status: 'active', trialEndsAt: Date.now() + 9e9 },
    'businesses/urban01/members/u_owner': { role: 'owner' }, 'businesses/urban01/members/u_staff': { role: 'staff' },
    'businesses/urban01/customers/c1': { walletGoogle: true, cardToken: TOKEN },
    'businesses/urban01/customers/c2': { walletGoogle: false, cardToken: 'otherTokenAAAAAAAAAAAAAA' },
    'businesses/urban01/customers/c3': { walletGoogle: true, cardToken: 'thirdTokenAAAAAAAAAAAAAA' },
    [`cards/${TOKEN}`]: CARD, 'cards/thirdTokenAAAAAAAAAAAAAA': { ...CARD, customerId: 'c3' },
    'businesses/urban01/campaigns/camp1': { name: 'x' },
  };
  const sent = [];
  const g = { async addMessage(id, msg, notify) { sent.push([id, msg.header, msg.body]); return id.endsWith('c3') ? 'silent' : 'sent'; } };
  const h = createHandler({ firestore: fakeFirestore(docs), google: g, config: CFG, L, verifyToken: async (t) => ({ uid: t }) });
  const post = async (auth, body) => { const res = fakeRes(); await h({ method: 'POST', path: '/gwallet/message', query: {}, body, headers: auth ? { authorization: 'Bearer ' + auth } : {} }, res); return res; };
  const items = [{ customerId: 'c1', header: 'Hi', body: 'Double stamps' }, { customerId: 'c2', header: 'Hi', body: 'x' }, { customerId: 'c3', header: 'Hi', body: 'y' }];
  assert.equal((await post(null, { bid: 'urban01', items })).statusCode, 401);
  assert.equal((await post('u_staff', { bid: 'urban01', items })).statusCode, 403);
  assert.equal((await post('u_stranger', { bid: 'urban01', items })).statusCode, 403);
  const ok = await post('u_owner', { bid: 'urban01', campaignId: 'camp1', items });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.body, { sent: 1, silent: 1, apple: 0, notInWallet: 1, failed: 0 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0][2], 'Double stamps');
  assert.equal(docs['businesses/urban01/campaigns/camp1'].status, 'sent');
  assert.equal(docs['businesses/urban01/campaigns/camp1'].walletSent, 1);
});

test('receipt email: platform admin only, goes to the owner, marks the payment as emailed', async () => {
  copyFileSync('assets/js/core/receipt.js', 'functions/shared/receipt.js');
  const receipt = await import('../functions/shared/receipt.js');
  const { createMailer } = await import('../functions/email.js');
  const docs = {
    'platformAdmins/u_admin': { at: 1 },
    'businesses/urban01': { ...BIZ, name: 'Urban Coffee', lang: 'en' },
    'businesses/urban01/private/settings': { ownerEmail: 'karim@urban.test' },
    'businesses/urban01/payments/pay1': { receiptNo: 'NQ-2026-0007', at: Date.UTC(2026, 9, 27), plan: 'basic', months: 3, amount: 45, currency: 'USD', method: 'Sham Cash', periodStart: Date.UTC(2026, 9, 27), periodEnd: Date.UTC(2027, 0, 27) },
  };
  const calls = [];
  const fetchFn = async (url, opt) => { calls.push([url, JSON.parse(opt.body), opt.headers.Authorization]); return { ok: true, json: async () => ({ id: 'em_1' }) }; };
  const mk = (key) => createHandler({ firestore: fakeFirestore(docs), google: fakeGoogle(), config: { ...CFG, APP_NAME: { en: 'nuqatii', ar: 'نقاطي' }, LEGAL: { whatsapp: '+963900000000' } }, L: null, verifyToken: async (t) => ({ uid: t }), mailer: createMailer({ apiKey: key, fetchFn }), receipt });
  const post = async (h, auth, body) => { const res = fakeRes(); await h({ method: 'POST', path: '/gwallet/receipt', query: {}, body, headers: auth ? { authorization: 'Bearer ' + auth } : {} }, res); return res; };
  const h = mk('re_test');
  assert.equal((await post(h, null, { bid: 'urban01', pid: 'pay1' })).statusCode, 401);
  assert.equal((await post(h, 'u_owner', { bid: 'urban01', pid: 'pay1' })).statusCode, 403);
  assert.equal((await post(mk(''), 'u_admin', { bid: 'urban01', pid: 'pay1' })).statusCode, 503);   // no key yet
  const ok = await post(h, 'u_admin', { bid: 'urban01', pid: 'pay1' });
  assert.equal(ok.statusCode, 200); assert.equal(ok.body.to, 'karim@urban.test');
  const [url, body, authz] = calls[0];
  assert.equal(url, 'https://api.resend.com/emails'); assert.equal(authz, 'Bearer re_test');
  assert.deepEqual(body.to, ['karim@urban.test']);
  assert.match(body.subject, /NQ-2026-0007/);
  assert.match(body.html, /Urban Coffee/); assert.match(body.html, /\$45/); assert.match(body.html, /Basic plan/);
  assert.equal(docs['businesses/urban01/payments/pay1'].emailedTo, 'karim@urban.test');
});

test('ordering pilot: pass gets an "Order ahead" link only when switched on; order-ready notifies staff-only', async () => {
  const L = await import('../functions/shared/loyalty.js');
  const plain = buildObject({ issuerId: ISS, token: TOKEN, card: CARD, business: BIZ, rewards: REWARDS, siteUrl: 'https://nuqatii.com/' });
  assert.deepEqual(plain.linksModuleData.uris.map((u) => u.id), ['card']);
  const withOrder = buildObject({ issuerId: ISS, token: TOKEN, card: CARD, business: BIZ, rewards: REWARDS, siteUrl: 'https://nuqatii.com/', ordering: true });
  assert.equal(withOrder.linksModuleData.uris[0].uri, `https://nuqatii.com/rewards.html?c=${TOKEN}#order`);
  const docs = {
    'businesses/urban01': { ...BIZ, lang: 'ar' }, 'businesses/urban01/members/u_staff': { role: 'staff' }, 'businesses/urban01/members/u_mkt': { role: 'marketing' },
    'businesses/urban01/orders/ord1': { status: 'ready', code: 'K7P', cardToken: TOKEN },
    [`cards/${TOKEN}`]: { ...CARD, walletGoogle: true },
  };
  const sent = [];
  const g = { async addMessage(id, msg, notify) { sent.push([id, msg.header, notify]); return 'sent'; } };
  const h = createHandler({ firestore: fakeFirestore(docs), google: g, config: CFG, L, verifyToken: async (t) => ({ uid: t }) });
  const post = async (auth, body) => { const res = fakeRes(); await h({ method: 'POST', path: '/gwallet/order-ready', query: {}, body, headers: auth ? { authorization: 'Bearer ' + auth } : {} }, res); return res; };
  assert.equal((await post(null, { bid: 'urban01', oid: 'ord1' })).statusCode, 401);
  assert.equal((await post('u_mkt', { bid: 'urban01', oid: 'ord1' })).statusCode, 403);
  const ok = await post('u_staff', { bid: 'urban01', oid: 'ord1' });
  assert.equal(ok.statusCode, 200); assert.equal(ok.body.sent, true);
  assert.match(sent[0][1], /K7P/); assert.equal(sent[0][2], true);
});

test('wallet messages: they get an end date, and updates drop expired or undated ones', async () => {
  const { keepMessages, messageWindow } = await import('../functions/google.js');
  const now = Date.UTC(2026, 10, 3);
  const w = messageWindow(7, now);
  assert.equal(Date.parse(w.end.date) - now, 7 * 86400000);
  const kept = keepMessages([{ id: 'old' }, { id: 'expired', displayInterval: messageWindow(1, now - 3 * 86400000) }, { id: 'live', displayInterval: w }], now);
  assert.deepEqual(kept.map((m) => m.id), ['live']);
});

test('order ready: instant phone notification (web push) to every saved device, then the wallet message', async () => {
  const L = await import('../functions/shared/loyalty.js');
  const { createWebPush } = await import('../functions/push.js');
  const docs = {
    'businesses/urban01': { ...BIZ, lang: 'en', name: 'Urban Coffee' }, 'businesses/urban01/members/u_staff': { role: 'staff' },
    'businesses/urban01/orders/ord2': { status: 'ready', code: 'Q2M', cardToken: TOKEN },
    [`cards/${TOKEN}`]: { ...CARD, walletGoogle: false },
    [`cards/${TOKEN}/push/a1`]: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'x', auth: 'y' } },
    [`cards/${TOKEN}/push/b2`]: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', keys: { p256dh: 'x', auth: 'y' } },
  };
  const delivered = [];
  const send = async (sub, payload) => { if (sub.endpoint.endsWith('old')) { const e = new Error('gone'); e.statusCode = 410; throw e; } delivered.push([sub.endpoint, JSON.parse(payload)]); };
  const push = createWebPush({ publicKey: 'PUB', privateKey: 'PRIV', send });
  const h = createHandler({ firestore: fakeFirestore(docs), google: { addMessage: async () => 'sent' }, config: { ...CFG, GOOGLE_WALLET: { issuerId: '', region: 'europe-west1' } }, L, verifyToken: async (t) => ({ uid: t }), push });
  const res = fakeRes();
  await h({ method: 'POST', path: '/gwallet/order-ready', query: {}, body: { bid: 'urban01', oid: 'ord2' }, headers: { authorization: 'Bearer u_staff' } }, res);
  assert.equal(res.statusCode, 200); assert.equal(res.body.pushed, 1);
  assert.equal(delivered[0][1].title, 'Order #Q2M is ready ☕');
  assert.match(delivered[0][1].url, new RegExp(`rewards\\.html\\?c=${TOKEN}#order$`));
  assert.equal(createWebPush({ publicKey: 'PUB', privateKey: '' }).enabled(), false);   // off until the secret exists
  // A delivery order that is "ready" has left with the driver: the message says so.
  docs['businesses/urban01/orders/ord3'] = { status: 'ready', code: 'D7K', cardToken: TOKEN, type: 'delivery' };
  delivered.length = 0;
  const res2 = fakeRes();
  await h({ method: 'POST', path: '/gwallet/order-ready', query: {}, body: { bid: 'urban01', oid: 'ord3' }, headers: { authorization: 'Bearer u_staff' } }, res2);
  assert.equal(delivered[0][1].title, 'Order #D7K is on its way 🛵');
  assert.match(delivered[0][1].body, /out for delivery/);
});

test('campaign messages reach Apple Wallet too: the pass "Messages" line changes and the iPhone is pushed', async () => {
  const L = await import('../functions/shared/loyalty.js');
  const docs = {
    'businesses/urban01': { ...BIZ, status: 'active', trialEndsAt: Date.now() + 9e9 }, 'businesses/urban01/members/u_owner': { role: 'owner' },
    'businesses/urban01/customers/c1': { walletApple: true, cardToken: TOKEN },
    [`cards/${TOKEN}`]: { ...CARD, walletApple: true },
  };
  const touched = [];
  const apple = { enabled: () => true, touch: async (tok) => { touched.push(tok); return 1; } };
  const h = createHandler({ firestore: fakeFirestore(docs), google: { addMessage: async () => 'sent' }, config: { ...CFG, GOOGLE_WALLET: { issuerId: '', region: 'europe-west1' } }, L, apple, verifyToken: async (t) => ({ uid: t }) });
  const res = fakeRes();
  await h({ method: 'POST', path: '/gwallet/message', query: {}, body: { bid: 'urban01', items: [{ customerId: 'c1', header: 'Urban Coffee', body: 'Double stamps today!' }] }, headers: { authorization: 'Bearer u_owner' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { sent: 0, silent: 0, apple: 1, notInWallet: 0, failed: 0 });
  assert.equal(docs[`cards/${TOKEN}`].walletMsg.text, 'Urban Coffee — Double stamps today!');
  assert.deepEqual(touched, [TOKEN]);
  const { buildPassJson } = await import('../functions/apple.js');
  const pj = buildPassJson({ config: { APPLE_WALLET: { passTypeId: 'p', teamId: 't' } }, token: TOKEN, card: docs[`cards/${TOKEN}`], business: BIZ, rewards: [], siteUrl: 'https://nuqatii.com/', webServiceURL: 'https://x' });
  const news = pj.storeCard.backFields.find((f) => f.key === 'news');
  assert.equal(news.value, 'Urban Coffee — Double stamps today!'); assert.equal(news.changeMessage, '%@');
});

test('bring a friend: a welcome gift line shows until the first purchase', () => {
  const o = buildObject({ issuerId: ISS, token: TOKEN, card: { ...CARD, points: 0, refWelcome: 1 }, business: BIZ, rewards: REWARDS, siteUrl: 'https://x.io/' });
  const m = o.textModulesData.find((x) => x.id === 'refgift');
  assert.ok(m); assert.match(m.body, /1/);
  const after = buildObject({ issuerId: ISS, token: TOKEN, card: { ...CARD, refWelcome: 0 }, business: BIZ, rewards: REWARDS, siteUrl: 'https://x.io/' });
  assert.equal(after.textModulesData.find((x) => x.id === 'refgift'), undefined);
});
