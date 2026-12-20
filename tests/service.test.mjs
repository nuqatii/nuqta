// Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser shims for the demo backend.
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.addEventListener = () => {};

const L = await import('../assets/js/core/loyalty.js');
const { createMemoryDB } = await import('../assets/js/data/db-memory.js');
const { createMemoryAuth } = await import('../assets/js/data/auth-memory.js');
const { createService } = await import('../assets/js/data/service.js');
const { seedDemo, DEMO_ACCOUNTS, DEMO_CARD } = await import('../assets/js/data/demo-seed.js');

test('earn rules for each program type', () => {
  assert.equal(L.earnFor({ type: 'points', per: 10, earn: 1 }, { amount: 1255 }), 125);
  assert.equal(L.earnFor({ type: 'points', per: 1, earn: 2 }, { amount: 50 }), 100);
  assert.equal(L.earnFor({ type: 'visits', earn: 1 }, { amount: 999 }), 1);
  assert.equal(L.earnFor({ type: 'stamps', earn: 1 }, { qty: 3 }), 3);
  assert.equal(L.earnFor({ type: 'spend', per: 1, earn: 1 }, { amount: 70.9 }), 70);
});

test('tiers, unlocks, phone and code helpers', () => {
  const tiers = L.defaultTiers();
  assert.equal(L.tierFor(tiers, 0).id, 'bronze');
  assert.equal(L.tierFor(tiers, 5000).id, 'gold');
  assert.equal(L.nextTier(tiers, 5000).id, 'vip');
  const rw = [{ id: 'a', cost: 500, active: true }, { id: 'b', cost: 1000, active: false }];
  assert.deepEqual(L.newlyUnlocked(rw, 450, 520).map((r) => r.id), ['a']);
  assert.equal(L.normalizePhone('٠٩٤٤ ١٢٣ ٤٥٦'), '+963944123456');
  assert.equal(L.normalizePhone('00963944123456'), '+963944123456');
  assert.equal(L.normalizePhone('12'), '');
  assert.match(L.redemptionCode(), /^R-[A-Z2-9]{6}$/);
  assert.equal(L.parseAmount('١٬٢٥٠'.replace('٬', ',')), 1250);
  assert.equal(L.renderTemplate('Hi {{first_name}} at {{business_name}}', { first_name: 'Maya', business_name: "Joe's" }), "Hi Maya at Joe's");
  assert.ok(L.matchesRules({ lastVisitAt: Date.now() - 40 * L.DAY }, [{ field: 'daysSinceVisit', op: 'gte', value: 30 }]));
});

const db = createMemoryDB(); const auth = createMemoryAuth();
await seedDemo(db, auth);
const S = createService({ db, auth, mode: 'demo' });

test('demo seed has the promised shape', async () => {
  await S.signIn(DEMO_ACCOUNTS.owner.email, 'demo1234');
  const [m] = await S.myMemberships();
  assert.equal(m.name, "Joe's Pizza");
  const cs = await S.listCustomers(m.businessId);
  assert.equal(cs.length, 250);
  const acts = await S.listActivity(m.businessId, {});
  assert.ok(acts.filter((a) => a.type === 'purchase').length >= 500, 'needs 500+ transactions');
  assert.equal((await S.listRewards(m.businessId)).length, 5);
  assert.ok(new Set(cs.map((c) => c.tierId)).size >= 3, 'multiple tiers populated');
});

test('owner journey: create business → join → purchase → redeem', async () => {
  await S.signOut();
  await S.signUp('new@cafe.test', 'secret1', 'Rasha'); S.auth._confirmEmail(); await S.checkVerified();
  const b = await S.createBusiness({ name: 'Rasha Café', type: 'cafe', termsAccepted: true, programType: 'points', firstReward: { name: 'Free coffee', cost: 50 } });
  assert.equal(b.slug, 'rasha-cafe');
  const j = await S.joinProgram('rasha-cafe', { firstName: 'Maya', phone: '0944 000 111' });
  await assert.rejects(S.joinProgram('rasha-cafe', { firstName: 'Maya', phone: '+963944000111' }), /already-member/);
  const c = await S.findCustomer(b.id, '0944000111');
  assert.equal(c.memberNumber, '100001');
  const p = await S.recordPurchase(b.id, { customerId: c.id, amount: 600 });
  assert.equal(p.earned, 60);
  assert.equal(p.unlocked.length, 1, 'free coffee unlocked');
  const card = await S.getCard(j.cardToken);
  assert.equal(card.card.points, 60);
  const red = await S.requestRedemption(j.cardToken, card.rewards[0].id);
  const done = await S.redeemCode(b.id, red.code.toLowerCase());
  assert.equal(done.balance, 10);
  await assert.rejects(S.redeemCode(b.id, red.code), /code-used/, 'single use');
  const acts = await S.listCardActivity(j.cardToken);
  assert.deepEqual(acts.map((a) => a.type).sort(), ['join', 'purchase', 'redeem']);
});

test('tenant isolation and roles', async () => {
  await S.signOut();
  await S.signIn(DEMO_ACCOUNTS.other.email, 'demo1234');           // Urban Coffee owner
  await assert.rejects(S.listCustomers('joespizza01'), /permission-denied/);
  await assert.rejects(S.recordPurchase('joespizza01', { customerId: 'cust_maya', amount: 100 }), /permission-denied/);
  await S.signOut();
  await S.signIn(DEMO_ACCOUNTS.staff.email, 'demo1234');           // cashier
  const r = await S.recordPurchase('joespizza01', { customerId: 'cust_maya', amount: 1000 });
  assert.equal(r.earned, 100);
  await assert.rejects(S.saveReward('joespizza01', { name: 'x', cost: 1 }), /permission-denied/);
  await assert.rejects(S.listMembers('joespizza01'), /permission-denied/);
  const maya = await S.getCard(DEMO_CARD);
  assert.ok(maya.card.points >= 920);
  const ok = await S.redeemCode('joespizza01', 'R-DEMO42');
  assert.equal(ok.rewardName, 'Free dessert');
});

test('invited staff get their role only after confirming their email', async () => {
  await S.signOut();
  await S.signUp('new.cashier@joespizza.demo', 'secret1', 'Hadi');
  assert.equal(S.needsVerification(), true);
  assert.equal((await S.myMemberships()).length, 0);
  await assert.rejects(S.createBusiness({ name: 'Sneaky', termsAccepted: true }), /email-not-verified/);
  assert.equal(await S.checkVerified(), false);   // link not tapped yet
  S.auth._confirmEmail();
  assert.equal(await S.checkVerified(), true);
  assert.equal(S.needsVerification(), false);
  const ms = await S.myMemberships();
  assert.equal(ms[0]?.role, 'staff');
});

test('subscription states: trial → grace → expired → paid', () => {
  const now = Date.UTC(2026, 9, 11);
  const b = { status: 'active', createdAt: now - 10 * L.DAY, trialEndsAt: now + 20 * L.DAY, paidUntil: null };
  assert.equal(L.accessState(b, now).state, 'trial');
  assert.equal(L.accessState(b, now).daysLeft, 20);
  assert.equal(L.accessState(b, now + 21 * L.DAY).state, 'grace');
  assert.equal(L.canOperate(b, now + 22 * L.DAY), true);
  assert.equal(L.accessState(b, now + 24 * L.DAY).state, 'expired');
  // Paying during the trial adds the months after the trial ends.
  const paid = { ...b, paidUntil: L.extendPaid(b, 1, now) };
  assert.ok(paid.paidUntil > b.trialEndsAt + 27 * L.DAY);
  assert.equal(L.accessState(paid, now + 40 * L.DAY).state, 'active');
  // Paying after expiry starts from today.
  const late = now + 60 * L.DAY;
  assert.ok(L.extendPaid(b, 1, late) - late < 32 * L.DAY);
  assert.equal(L.accessState({ ...b, status: 'suspended' }, now).state, 'suspended');
  // Legacy business without trialEndsAt gets the default trial from createdAt.
  assert.equal(L.accessState({ status: 'active', createdAt: now }, now + 29 * L.DAY).state, 'trial');
});

test('expired business is locked; admin payment unlocks it', async () => {
  await S.signOut();
  await S.signIn(DEMO_ACCOUNTS.admin.email, 'demo1234');
  const list = await S.adminListBusinesses();
  const rose = list.find((b) => b.slug === 'rosesalon');
  assert.equal(L.accessState(rose).state, 'expired');
  await assert.rejects(S.joinProgram('rosesalon', { firstName: 'Nour', phone: '0933 222 111' }), /subscription-ended/);
  await S.adminMarkPaid(rose.id, { months: 1, plan: 'basic', amount: 15, currency: 'USD', method: 'Cash' });
  assert.equal(L.accessState(await S.getBusiness(rose.id)).state, 'active');
  const j = await S.joinProgram('rosesalon', { firstName: 'Nour', phone: '0933 222 111' });
  assert.ok(j.cardToken);
  assert.equal((await S.listPayments(rose.id)).length, 1);
  const uc = list.find((b) => b.slug === 'urbancoffee');
  const before = (await S.getBusiness(uc.id)).trialEndsAt;
  await S.adminExtendTrial(uc.id, 14);
  assert.equal((await S.getBusiness(uc.id)).trialEndsAt, before + 14 * L.DAY);
});

test('new businesses start on the platform trial length', async () => {
  await S.signOut();
  await S.signUp('trial@shop.test', 'secret1', 'T'); S.auth._confirmEmail(); await S.checkVerified();
  const b = await S.createBusiness({ name: 'Trial Shop', type: 'retail', termsAccepted: true });
  assert.equal(b.plan, 'trial');
  assert.equal(L.accessState(b).state, 'trial');
  assert.equal(L.accessState(b).daysLeft, 30);
});

test('the platform admin account cannot own a business', async () => {
  await S.signOut();
  await S.signIn(DEMO_ACCOUNTS.admin.email, 'demo1234');
  await assert.rejects(S.createBusiness({ name: 'Admin Shop', type: 'retail', termsAccepted: true }), /admin-no-business/);
});

test('stamp cards count in rounds: progress resets, rewards stack, redeeming takes one off', () => {
  const prog = { type: 'stamps', goal: 6 };
  const rw = [{ id: 'p', cost: 6, active: true }];
  assert.deepEqual(L.stampState(prog, rw, 5), { goal: 6, progress: 5, ready: 0, left: 1 });
  assert.deepEqual(L.stampState(prog, rw, 6), { goal: 6, progress: 0, ready: 1, left: 6 });
  assert.deepEqual(L.stampState(prog, rw, 13), { goal: 6, progress: 1, ready: 2, left: 5 });
  assert.equal(L.readyCount(prog, rw, 13), 2);
  assert.deepEqual(L.stampState(prog, rw, 13 - 6), { goal: 6, progress: 1, ready: 1, left: 5 });   // after redeeming one
  assert.equal(L.readyCount({ type: 'points' }, [{ cost: 100, active: true }, { cost: 500, active: true }], 300), 1);
});

test('terms must be accepted; customers can ask for deletion and the owner removes their details', async () => {
  await S.signOut();
  await S.signUp('legal@shop.test', 'secret1', 'L'); S.auth._confirmEmail(); await S.checkVerified();
  await assert.rejects(S.createBusiness({ name: 'No Terms', type: 'retail' }), /terms-required/);
  const b = await S.createBusiness({ name: 'Legal Shop', type: 'retail', termsAccepted: true, termsVersion: '2026-10-13' });
  assert.equal(b.terms.version, '2026-10-13');
  const j = await S.joinProgram(b.slug, { firstName: 'Hiba', phone: '0966 111 222' });
  await S.requestDeletion(j.cardToken);
  const reqs = await S.listDeletionRequests(b.id);
  assert.equal(reqs.length, 1);
  await S.deleteCustomerData(b.id, reqs[0].id);
  assert.equal((await S.listCustomers(b.id)).length, 0);
  assert.equal(await S.getCard(j.cardToken), null, 'card stops working');
  assert.equal((await S.listDeletionRequests(b.id)).length, 0);
  // The same phone can join again as a fresh member.
  assert.ok((await S.joinProgram(b.slug, { firstName: 'Hiba', phone: '0966 111 222' })).cardToken);
});

test('birthdays: today, this week, next year and 29 February', () => {
  const now = new Date(2026, 9, 22, 15, 0).getTime();   // 22 Oct 2026, afternoon
  assert.equal(L.daysToBirthday('1990-10-22', now), 0);
  assert.equal(L.daysToBirthday('1990-10-25', now), 3);
  assert.equal(L.daysToBirthday('1990-10-21', now), 364);
  assert.equal(L.daysToBirthday('', now), null);
  assert.equal(L.daysToBirthday('2000-02-29', new Date(2027, 1, 28).getTime()), 0);   // not a leap year → 28 Feb
});

test('admin can set the trial end date earlier to undo a mistaken extension', async () => {
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  const [b] = await S.adminListBusinesses();
  const d = new Date(Date.now() + 5 * L.DAY); const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const until = await S.adminSetTrialEnd(b.id, ymd);
  assert.equal(new Date(until).getDate(), d.getDate());
  assert.equal((await S.getBusiness(b.id)).trialEndsAt, until);
  await assert.rejects(S.adminSetTrialEnd(b.id, 'soon'), /invalid/);
});

test('Basic includes up to 3 branches; Enterprise has no limit; old plan names count as Basic', async () => {
  assert.equal(L.planKey('starter'), 'basic'); assert.equal(L.planKey('professional'), 'basic'); assert.equal(L.planKey('enterprise'), 'enterprise');
  assert.equal(L.maxLocations({ plan: 'trial' }), 3); assert.equal(L.maxLocations({ plan: 'enterprise' }), Infinity);
  await S.signOut(); await S.signIn('owner@joespizza.demo', 'demo1234');
  const [m] = await S.myMemberships(); const bid = m.businessId;
  const have = (await S.listLocations(bid)).length;
  for (let i = have; i < 3; i++) await S.saveLocation(bid, { name: 'Branch ' + i });
  await assert.rejects(S.saveLocation(bid, { name: 'One too many' }), /location-limit/);
  const first = (await S.listLocations(bid))[0];
  await S.saveLocation(bid, { ...first, name: 'Renamed' });   // editing an existing branch is always fine
});

test('online ordering: off by default; with both switches on a customer orders and "Collected" adds points', async () => {
  await S.signOut(); await S.signIn('owner@joespizza.demo', 'demo1234');
  const [m] = await S.myMemberships(); const bid = m.businessId;
  const item = await S.saveMenuItem(bid, { name: 'Margherita', nameAr: 'مارغريتا', price: 2500, category: 'Pizza' });
  await S.saveMenuItem(bid, { name: 'Sold out pie', price: 9999, available: false });
  const menu = await S.listMenu(bid);
  const gone = menu.find((x) => x.available === false).id;
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] }), /ordering-off/);   // switches off
  assert.equal((await S.getCard(DEMO_CARD)).ordering, false);
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  await S.adminSetPlatformFeature('ordering', true);
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] }), /ordering-off/);   // business switch still off
  await S.adminSetFeature(bid, 'ordering', true);
  assert.equal((await S.getCard(DEMO_CARD)).ordering, true);
  // The customer (no login) orders 2 pizzas; the phone's price is ignored, sold-out items are dropped.
  const o = await S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2, price: 1 }, { id: gone, qty: 1 }], note: 'extra cheese', pickup: 'ASAP' });
  assert.equal(o.total, 5000);
  const before = (await S.getCard(DEMO_CARD)).card.points;
  await S.signOut(); await S.signIn('staff@joespizza.demo', 'demo1234');
  await assert.rejects(S.setOrderStatus(bid, o.id, 'collected'), /order-moved/);   // must be accepted first
  await S.setOrderStatus(bid, o.id, 'accepted');
  await S.setOrderStatus(bid, o.id, 'ready');
  assert.equal((await S.db.get(`cards/${DEMO_CARD}/orders/${o.id}`)).status, 'ready');
  const r = await S.setOrderStatus(bid, o.id, 'collected');
  assert.ok(r.earned > 0);
  assert.equal((await S.getCard(DEMO_CARD)).card.points, before + r.earned);
  // Customers can cancel only before the café starts; 3 open orders at most.
  const o2 = await S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] });
  await S.cancelMyOrder(DEMO_CARD, o2.id);
  assert.equal((await S.db.get(`businesses/${bid}/orders/${o2.id}`)).status, 'cancelled');
  for (let i = 0; i < 3; i++) await S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] });
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] }), /too-many-orders/);
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  await S.adminSetPlatformFeature('ordering', false);
  assert.equal((await S.getCard(DEMO_CARD)).ordering, false);
});

test('delivery and scheduled orders: admin switch, business pause, area fees, minimum, opening hours, notice', async () => {
  const L = await import('../assets/js/core/loyalty.js');
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  await S.adminSetPlatformFeature('ordering', true);
  const bid = (await S.getCard(DEMO_CARD)).card.businessId;
  const item = (await S.listMenu(bid)).find((m) => m.name === 'Margherita').id;
  const addr = (areaId) => ({ areaId, details: 'Al-Jalaa St, Bldg 12', landmark: 'next to the pharmacy', phone: '0944 123 456', lat: 33.51, lng: 36.27 });
  // clear the open orders left by the previous test
  await S.signOut(); await S.signIn('staff@joespizza.demo', 'demo1234');
  for (const o of (await S.db.list(`businesses/${bid}/orders`)).filter((x) => L.ORDER_OPEN.includes(x.status))) await S.setOrderStatus(bid, o.id, 'declined', { reason: 'test' });

  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: addr('x') }), /delivery-off/);   // admin hasn't turned it on
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  await S.adminSetFeature(bid, 'delivery', true);
  assert.equal((await S.getCard(DEMO_CARD)).delivery, false);   // no areas yet
  await S.signOut(); await S.signIn('owner@joespizza.demo', 'demo1234');
  await S.setOrderSettings(bid, { deliveryAreas: [{ name: 'Mazzeh', fee: 15000 }, { name: 'Malki', fee: 20000 }, { name: '  ', fee: 1 }], deliveryMin: 3000, leadMinutes: 60, hours: null });
  const os = (await S.getBusiness(bid)).orderSettings;
  assert.equal(os.deliveryAreas.length, 2); assert.equal(os.leadMinutes, 60);
  const mazzeh = os.deliveryAreas[0].id;
  assert.equal((await S.getCard(DEMO_CARD)).delivery, true);

  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: addr('nope') }), /delivery-area/);
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: { areaId: mazzeh, details: '', phone: '' } }), /delivery-address/);
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }], type: 'delivery', address: addr(mazzeh) }), /delivery-min/);   // 2,500 < 3,000
  const d = await S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: addr(mazzeh) });
  assert.equal(d.total, 20000);
  const saved = await S.db.get(`businesses/${bid}/orders/${d.id}`);
  assert.deepEqual([saved.type, saved.subtotal, saved.deliveryFee, saved.address.area, saved.address.lat, saved.when], ['delivery', 5000, 15000, 'Mazzeh', 33.51, null]);
  assert.equal((await S.db.get(`cards/${DEMO_CARD}/orders/${d.id}`)).address.phone, '0944 123 456');

  // A first-time customer gets one delivery at a time.
  const visits = (await S.db.get(`cards/${DEMO_CARD}`)).visits;
  await S.db.update(`cards/${DEMO_CARD}`, { visits: 0 });
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: addr(mazzeh) }), /first-delivery-limit/);
  await S.db.update(`cards/${DEMO_CARD}`, { visits });

  // Ready time: at least the business's notice (60 min), inside opening hours.
  const b = await S.getBusiness(bid);
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }], when: Date.now() + 20 * 60000 }), /bad-time/);
  const slot = L.orderSlots(b)[1].times[3];
  const sch = await S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }], when: slot });
  assert.equal((await S.db.get(`businesses/${bid}/orders/${sch.id}`)).when, slot);
  const hhmm = (ms) => { const x = new Date(ms); return `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
  await S.setOrderSettings(bid, { hours: { open: hhmm(Date.now() + 2 * 3600e3), close: hhmm(Date.now() + 4 * 3600e3) }, leadMinutes: 0 });
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 1 }] }), /closed-now/);   // closed: must choose a time
  await S.setOrderSettings(bid, { hours: null });

  // Staff: "out for delivery", then "delivered" — points on the items only, not the fee.
  await S.signOut(); await S.signIn('staff@joespizza.demo', 'demo1234');
  await S.setOrderStatus(bid, d.id, 'accepted'); await S.setOrderStatus(bid, d.id, 'ready');
  const r = await S.setOrderStatus(bid, d.id, 'collected');
  const actId = (await S.db.get(`businesses/${bid}/orders/${d.id}`)).activityId;
  const act = (await S.db.list(`businesses/${bid}/activity`)).find((a) => a.id === actId);
  assert.equal(act.amount, 5000); assert.ok(r.earned > 0);

  // The business pauses delivery when it's busy; pickup still works.
  await S.signOut(); await S.signIn('owner@joespizza.demo', 'demo1234');
  await S.setOrderSettings(bid, { deliveryPaused: true });
  assert.equal((await S.getCard(DEMO_CARD)).delivery, false);
  await assert.rejects(S.placeOrder(DEMO_CARD, { items: [{ id: item, qty: 2 }], type: 'delivery', address: addr(mazzeh) }), /delivery-off/);
  await S.signOut(); await S.signIn('admin@nuqta.demo', 'demo1234');
  await S.adminSetPlatformFeature('ordering', false);
});

test('bring a friend: invite link, nothing at sign-up, welcome + bonus on the first paid visit, monthly cap carries over', async () => {
  await S.signOut();
  await S.signUp('ref@cafe.test', 'secret1', 'Lina'); S.auth._confirmEmail(); await S.checkVerified();
  const b = await S.createBusiness({ name: 'Lina Coffee', type: 'cafe', termsAccepted: true, programType: 'stamps', firstReward: { name: 'Free coffee', cost: 8 } });
  const prog = (await S.getBusiness(b.id)).program;
  // Off by default: no invite link.
  const amjad = await S.joinProgram(b.slug, { firstName: 'Amjad', phone: '0944 100 000' });
  await assert.rejects(S.myInviteCode(amjad.cardToken), /referral-off/);
  await S.updateBusiness(b.id, { program: { ...prog, referral: { on: true, welcome: 1, bonus: 1, cap: 2, carry: true } } }, 'program');
  const code = await S.myInviteCode(amjad.cardToken);
  assert.match(code, L.REF_CODE_RE);
  assert.equal(await S.myInviteCode(amjad.cardToken), code, 'same code every time');
  const biz = await S.getBusiness(b.id);
  assert.equal(await S.inviteValid(b.id, code, biz.program), true);
  assert.equal(await S.inviteValid(b.id, 'ABCDEFGH', biz.program), false);
  // Three friends join from the link: 0 stamps each, a welcome gift waiting.
  const friends = [];
  for (const [i, n] of ['Sara', 'Omar', 'Hala'].entries()) {
    const j = await S.joinProgram(b.slug, { firstName: n, phone: `0944 20${i} 000`, ref: code.toLowerCase() });
    assert.equal(j.referred, true);
    const card = (await S.getCard(j.cardToken)).card;
    assert.equal(card.points, 0); assert.equal(card.refWelcome, 1);
    friends.push(j);
  }
  const fake = await S.joinProgram(b.slug, { firstName: 'Nobody', phone: '0944 300 000', ref: 'ZZZZZZZZ' });
  assert.equal(fake.referred, false, 'unknown code is ignored');
  let waiting = (await S.listCustomers(b.id)).filter(L.referralWaiting);
  assert.equal(waiting.length, 3, 'joined, not visited yet');
  // First paid visit: friend gets welcome + purchase stamp, the referrer a bonus.
  const p1 = await S.recordPurchase(b.id, { customerId: friends[0].customerId, amount: 0, qty: 1 });
  assert.equal(p1.earned, 2); assert.equal(p1.welcome, 1); assert.equal(p1.referral.units, 1);
  assert.equal((await S.getCard(friends[0].cardToken)).card.refWelcome, 0);
  assert.equal((await S.getCard(amjad.cardToken)).card.points, 1);
  // A second visit gives only the normal stamp.
  const p1b = await S.recordPurchase(b.id, { customerId: friends[0].customerId, amount: 0, qty: 1 });
  assert.equal(p1b.earned, 1); assert.equal(p1b.referral, null);
  await S.recordPurchase(b.id, { customerId: friends[1].customerId, amount: 0, qty: 1 });
  // Third friend this month is over the cap of 2: the bonus waits for next month.
  const p3 = await S.recordPurchase(b.id, { customerId: friends[2].customerId, amount: 0, qty: 1 });
  assert.equal(p3.earned, 2, 'the friend still gets the welcome stamp');
  assert.equal(p3.referral.units, 0); assert.equal(p3.referral.banked, 1);
  let ref = await S.db.get(`businesses/${b.id}/customers/${amjad.customerId}`);
  assert.equal(ref.points, 2); assert.equal(ref.refCount, 3); assert.equal(ref.refBanked, 1);
  waiting = (await S.listCustomers(b.id)).filter(L.referralWaiting);
  assert.equal(waiting.length, 0, 'everyone left the group after the first scan');
  const f = await S.db.get(`businesses/${b.id}/customers/${friends[2].customerId}`);
  assert.equal(f.referrerId, amjad.customerId); assert.equal(f.refStatus, 'done');
  // Next month the referrer's own visit releases the waiting bonus.
  await S.db.update(`businesses/${b.id}/customers/${amjad.customerId}`, { refMonth: '2000-01' });
  const own = await S.recordPurchase(b.id, { customerId: amjad.customerId, amount: 0, qty: 1 });
  assert.equal(own.released, 1); assert.equal(own.earned, 2);
  ref = await S.db.get(`businesses/${b.id}/customers/${amjad.customerId}`);
  assert.equal(ref.refBanked, 0); assert.equal(ref.points, 4);
  const types = (await S.listCardActivity(amjad.cardToken)).map((a) => a.type);
  assert.equal(types.filter((t) => t === 'ref_bonus').length, 3);
});

test('bring a friend settings are clamped and the cap can drop extra bonuses', () => {
  const s = L.referralSettings({ referral: { on: true, welcome: -3, bonus: '2', cap: 999, carry: false } });
  assert.deepEqual(s, { on: true, welcome: 0, bonus: 2, cap: 100, carry: false });
  const now = new Date(2026, 11, 10).getTime();
  const r = L.referralCredit({ refMonth: L.monthKey(now), refMonthCount: 2 }, { ...s, cap: 2 }, { now });
  assert.equal(r.units, 0); assert.equal(r.lost, 1); assert.equal(r.patch.refBanked, 0);
  const n = L.referralCredit({ refMonth: '2026-11', refMonthCount: 2 }, { ...s, cap: 2 }, { now });
  assert.equal(n.units, 2, 'a new month resets the count');
});
