# Bring a friend (referrals) update, 17 Dec 2026

## What it does
- A member opens their card page (rewards.html) and taps "Invite a friend". They get a link like
  `rewards.html?b=<shop>&r=<CODE>` to share on WhatsApp or anywhere.
- A friend who joins from that link gets the card with 0 stamps and a note on the card page and on the
  Google / Apple Wallet pass: "Welcome gift waiting". Nothing is earned at sign-up.
- On the friend's first paid visit, when staff scan the card: the friend gets the welcome stamps plus
  the normal purchase stamp, and the person who invited them gets the bonus stamps.
- Monthly cap per inviter (default 5 friends a month). If "carry over" is on, bonuses over the cap are
  saved and paid on the inviter's next visit in a new month. If it is off, they are lost.
- Customers page: new filter "Joined, not visited yet" with "Invited by" and "Joined" columns and a
  "Send them an offer" button that opens a campaign for that group. People leave the group by
  themselves after their first scan. The dashboard shows a green bar when anyone is in the group.
- Campaigns: two new audiences, "Joined, not visited yet" and "Joined from an invite".
- Customer profile shows who invited them and how many friends they brought. CSV export has
  invited_by and friends_brought columns.

## How to turn it on
Business app, Program page, "Bring a friend" panel: switch it on, set welcome stamps, bonus stamps,
monthly cap and carry over, then Save. It is off for every shop until switched on.

## Files changed
- firestore.rules (new refCodes collection, referral fields on join and scan)
- assets/js/core/loyalty.js and functions/shared/loyalty.js (referral maths)
- assets/js/data/service.js (join with invite, first-visit rewards, invite codes)
- assets/js/pages/: biz-program.js, biz-customers.js, biz-crm.js, biz-checkout.js, biz-dashboard.js,
  biz-common.js, customer.js
- assets/js/core/i18n.js (English and Arabic text), assets/css/app.css
- functions/pass.js (Google pass note), functions/apple.js (Apple pass note)
- assets/js/data/demo-seed.js and assets/js/data/db-memory.js (demo data, demo key now v9)
- sw.js (cache nuqta-v14 so phones get the new files)
- tests/ (new tests), PROJECT_CONTEXT.md

## Database and rules steps
- Upload the whole zip to GitHub (nuqatii/nuqta, main). Because firestore.rules, loyalty.js and
  functions/ changed, the GitHub workflow deploys the rules and the functions by itself.
  Check the Actions tab shows a green run.
- No data migration. Old members simply have no referral fields.
- New collection `refCodes` (one doc per invite code) is created by the app. Nothing to set up.
- The lookup by `refCode` on customers uses Firestore's automatic single-field index. No new index.

## How to test
1. Demo first: open app.html?mode=demo (Joe's Pizza has Bring a friend on). Open Customers and pick
   "Joined, not visited yet": you should see 5 people with who invited them.
2. In demo, scan one of them at checkout: the result shows the welcome gift and the inviter's bonus,
   and the person leaves the group.
3. Live (after upload): switch it on for a test shop, open your own card, tap "Invite a friend", open
   the link on another phone, join, check the "Welcome gift waiting" note on the wallet pass, then scan
   that card once and check both cards' stamps.

## Not checked here
- The Firestore rules tests (tests/rules) need the Firebase emulator, which was not installed here.
  On your computer, run `npm install` then `npm run test:rules` in the site folder if you want them.
- No browser was available, so the screens were not clicked through. Service, text and wallet pass
  logic was tested.
