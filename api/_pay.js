/* CODE · manual payments through the Telegram bot — shared by api/tg.js (the bot's webhook) and api/pay.js (site + admin panel).
   Flow: site creates an order → the person opens the bot by its deep link → the bot sends the payment details →
   the person sends a receipt and confirms the cabinet email → the admin activates (in Telegram or in the admin panel) →
   the subscription is written, and the person gets a Telegram message and the «paid_plan» email.
   Needs in Vercel: TELEGRAM_BOT_TOKEN (from @BotFather) and SUPABASE_SERVICE_ROLE_KEY; emails also need RESEND_API_KEY. */
const crypto = require('crypto');
const SB_URL = process.env.SUPABASE_URL || 'https://blwyzqxhzvjzhqkabesi.supabase.co';
const SB_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_v2wRmfGkiVW7fF6wIkPZBg_fjeS3wBu';
const SERVICE = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^['"]|['"]$/g, '');
const ORIGIN = 'https://code-matrix.space';

const PRICE = { plus: { m: 199, y: 1790 }, pro: { m: 549, y: 4990 }, pack: { m: 149 } };
const PLAN_N = { plus: 'Plus', pro: 'Pro', pack: { uk: 'Пакет', en: 'Pack' } };
const OPEN = ['new', 'started', 'req_sent', 'need_email', 'receipt', 'review'];
const DEF = { payLink: 'https://send.monobank.ua/95XbKeHcMi', requisites: '', purpose: 'Оплата інформаційних послуг, заявка {code}', hours: 12, autoReq: true, admins: [], bot: '' };

const HS = () => (/^sb_secret_/.test(SERVICE) ? { apikey: SERVICE, 'content-type': 'application/json' } : { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' });
async function sb(path, opt) {
  opt = opt || {};
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { method: opt.method || 'GET', headers: Object.assign(HS(), opt.prefer ? { Prefer: opt.prefer } : {}), body: opt.body ? JSON.stringify(opt.body) : undefined });
  const t = await r.text();
  if (!r.ok) { const e = new Error(t.slice(0, 300)); e.code = /pay_orders/.test(t) && /does not exist|not find/i.test(t) ? 'no_table' : 'db'; throw e; }
  return t ? JSON.parse(t) : null;
}
const hm = k => crypto.createHmac('sha256', TOKEN || 'none').update(k).digest('hex');
const WH_SECRET = () => hm('webhook').slice(0, 40);
const ADMIN_CODE = () => hm('admin-link').slice(0, 8).toUpperCase();

async function settings() {
  try { const a = await sb('admin_settings?select=value&key=eq.pay'); return Object.assign({}, DEF, (a[0] && a[0].value) || {}); } catch (_) { return Object.assign({}, DEF); }
}
async function saveSettings(patch) {
  const cur = await settings(), v = Object.assign(cur, patch);
  await sb('admin_settings?on_conflict=key', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { key: 'pay', value: v, updated_at: new Date().toISOString() } });
  return v;
}

async function tg(method, body) {
  if (!TOKEN) { const e = new Error('no_token'); e.code = 'no_token'; throw e; }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || ('telegram ' + r.status)); e.code = 'telegram'; throw e; }
  return j.result;
}
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const say = (chat, text, extra) => tg('sendMessage', Object.assign({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }, extra || {}));

const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.randomBytes(6), b => ALPH[b % ALPH.length]).join('');
const getOrder = async id => (await sb(`pay_orders?select=*&id=eq.${encodeURIComponent(String(id).toUpperCase())}`))[0] || null;
const updOrder = (id, patch) => sb(`pay_orders?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', prefer: 'return=representation', body: Object.assign({ updated_at: new Date().toISOString() }, patch) }).then(a => a && a[0]);
const openOrderForChat = async chat => (await sb(`pay_orders?select=*&tg_chat=eq.${chat}&status=in.(${OPEN.join(',')})&order=updated_at.desc&limit=1`))[0] || null;

const planName = (o, lang) => { const n = PLAN_N[o.plan]; return typeof n === 'string' ? n : n[lang === 'en' ? 'en' : 'uk']; };
const perName = (o, lang) => o.plan === 'pack' ? '' : lang === 'en' ? (o.period === 'y' ? 'year' : 'month') : (o.period === 'y' ? 'рік' : 'місяць');
const fmtDate = (d, lang) => new Date(d).toLocaleDateString(lang === 'en' ? 'en-GB' : 'uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' });
/* monobank «send» link with the order's amount filled in, e.g. …/95XbKeHcMi?a=199.00 */
const payUrl = (o, s) => { const l = String((s && s.payLink) || '').trim(); if (!/^https:\/\//.test(l)) return ''; try { const u = new URL(l); u.searchParams.set('a', Number(o.amount).toFixed(2)); return u.toString(); } catch (_) { return ''; } };
const orderLine = (o, lang) => `#${o.id} · ${planName(o, lang)}${o.plan === 'pack' ? '' : ' · ' + perName(o, lang)} · ${o.amount} ${lang === 'en' ? 'UAH' : 'грн'}`;

/* the account a subscription goes to: the order's own account if the email still matches it, else the account with that email */
async function findUser(email, uid) {
  email = String(email || '').trim().toLowerCase();
  if (uid) { const a = await sb(`user_data?select=id,email,profile&id=eq.${uid}`); if (a[0] && (!email || String(a[0].email || '').toLowerCase() === email)) return a[0]; }
  if (!email) return null;
  const a = await sb(`user_data?select=id,email,profile&email=ilike.${encodeURIComponent(email.replace(/[%_]/g, '\\$&'))}&limit=1`);
  return a[0] || null;
}

/* the bot's public profile: name, «What can this bot do?», short description, command menu (Ukrainian + English) */
const PROFILE = {
  uk: { name: 'CODE — матриця долі', short: 'Тарифи й підписка CODE: оплата, термін дії, продовження. Матриця долі й Таро з ШІ · code-matrix.space',
    desc: 'Офіційний бот CODE — сервісу матриці долі й Таро з ШІ ✦\n\nТут можна:\n• оформити й оплатити тариф Plus, Pro або Пакет\n• переглянути, до якого числа діє підписка\n• продовжити або підвищити тариф\n• написати в підтримку\n\nНатисніть «Почати» 👇',
    cmds: [['menu', 'Головне меню'], ['sub', 'Моя підписка'], ['plans', 'Тарифи й ціни'], ['help', 'Підтримка']] },
  en: { name: 'CODE — Destiny Matrix', short: 'CODE plans & subscription: payment, validity, renewal. Destiny Matrix & AI Tarot · code-matrix.space',
    desc: 'The official CODE bot — Destiny Matrix and AI Tarot ✦\n\nHere you can:\n• order and pay for Plus, Pro or a Pack\n• see how long your subscription is valid\n• renew or upgrade your plan\n• contact support\n\nPress «Start» 👇',
    cmds: [['menu', 'Main menu'], ['sub', 'My subscription'], ['plans', 'Plans & prices'], ['help', 'Support']] }
};
async function profile() {
  for (const [lang, P] of Object.entries(PROFILE)) {
    const lc = lang === 'uk' ? {} : { language_code: lang };
    await tg('setMyName', Object.assign({ name: P.name }, lc)).catch(() => {});
    await tg('setMyDescription', Object.assign({ description: P.desc }, lc)).catch(() => {});
    await tg('setMyShortDescription', Object.assign({ short_description: P.short }, lc)).catch(() => {});
    await tg('setMyCommands', Object.assign({ commands: P.cmds.map(([command, description]) => ({ command, description })) }, lc)).catch(() => {});
  }
  await tg('setChatMenuButton', { menu_button: { type: 'commands' } }).catch(() => {});
}

/* days of a new plan that the unused part of the current one is worth */
const dayPrice = (plan, per) => ((PRICE[plan] || {})[per === 'y' ? 'y' : 'm'] || 0) / (per === 'y' ? 365 : 30);
function creditDays(cur, plan, per) {
  if (!cur || !cur.paid_until) return 0;
  const left = Math.max(0, (new Date(cur.paid_until) - Date.now()) / 864e5), np = dayPrice(plan, per);
  return np ? Math.floor(left * dayPrice(cur.plan, cur.period) / np) : 0;
}
const isActive = s => !!(s && (s.plan === 'plus' || s.plan === 'pro') && s.paid_until && new Date(s.paid_until) > new Date());

/* Telegram chat ↔ CODE account (tg_links): set when the person opens the bot from the cabinet or after a paid order */
async function linkChat(chat, uid) { try { await sb('tg_links?on_conflict=chat', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { chat, user_id: uid, updated_at: new Date().toISOString() } }); return true; } catch (_) { return false; } }
async function chatUser(chat) {
  let l; try { l = (await sb(`tg_links?select=user_id&chat=eq.${chat}`))[0]; } catch (_) { l = null; }
  if (!l) return null;
  const u = (await sb(`user_data?select=id,email,profile&id=eq.${l.user_id}`))[0]; if (!u) return null;
  u.sub = (await sb(`subscriptions?select=*&user_id=eq.${u.id}`))[0] || null;
  return u;
}
const linkSig = uid => hm('link:' + uid).slice(0, 10);
const linkParam = uid => `l_${uid}_${linkSig(uid)}`;
/* a new order (or the same unpaid one from the last day) */
async function createOrder({ uid, email, plan, period, lang, chat }) {
  period = plan === 'pack' ? null : period === 'y' ? 'y' : 'm';
  const amount = PRICE[plan][period || 'm'], since = new Date(Date.now() - 864e5).toISOString();
  const who = uid ? `user_id=eq.${uid}` : chat ? `tg_chat=eq.${chat}` : null;
  if (who) { const ex = (await sb(`pay_orders?select=*&${who}&plan=eq.${plan}${period ? `&period=eq.${period}` : '&period=is.null'}&status=in.(new,started,req_sent,need_email)&created_at=gte.${since}&order=created_at.desc&limit=1`))[0]; if (ex) return ex; }
  /* new / renew (same plan is active) / upgrade (another plan is active: the admin sets the amount) */
  let kind = 'new';
  if (uid && plan !== 'pack') { const cur = (await sb(`subscriptions?select=plan,paid_until&user_id=eq.${uid}`))[0]; if (isActive(cur)) kind = cur.plan === plan ? 'renew' : 'upgrade'; }
  for (let i = 0; i < 3; i++) {
    try { return (await sb('pay_orders', { method: 'POST', prefer: 'return=representation', body: { kind, id: newCode(), user_id: uid || null, email: email || null, lang: lang === 'en' ? 'en' : 'uk', plan, period, amount, tg_chat: chat || null, status: chat ? 'started' : 'new' } }))[0]; }
    catch (e) { if (e.code === 'no_table') throw e; }
  }
  throw new Error('order_failed');
}

/* daily (from api/cron-emails): «your plan ends in 3 days» / «your plan has ended» in Telegram, with a «Renew» button */
async function tgReminders() {
  const out = { sent: [], skipped: [] };
  if (!TOKEN || !SERVICE) return out;
  const now = Date.now(), day = 864e5;
  const subs = await sb(`subscriptions?select=*&plan=in.(plus,pro)&paid_until=gte.${new Date(now - 2 * day).toISOString()}&paid_until=lte.${new Date(now + 4 * day).toISOString()}`);
  for (const s of subs) {
    const left = (new Date(s.paid_until) - now) / day, ref = String(s.paid_until).slice(0, 10);
    const kind = left > 2 && left <= 3.5 ? 'tg_expiring' : left <= 0 && left > -2 ? 'tg_expired' : null;
    if (!kind) continue;
    if ((await sb(`email_log?select=id&user_id=eq.${s.user_id}&kind=eq.${kind}&ref=eq.${ref}`)).length) { out.skipped.push(s.user_id + ':' + kind + ':sent'); continue; }
    let chats = [];
    try { chats = (await sb(`tg_links?select=chat&user_id=eq.${s.user_id}`)).map(x => x.chat); } catch (_) {}
    let lang = 'uk';
    try { const o = (await sb(`pay_orders?select=tg_chat,lang&user_id=eq.${s.user_id}&tg_chat=not.is.null&order=updated_at.desc&limit=1`))[0]; if (o) { lang = o.lang || 'uk'; if (!chats.length) chats = [o.tg_chat]; } } catch (_) {}
    if (!chats.length) { out.skipped.push(s.user_id + ':no_chat'); continue; }
    const en = lang === 'en', per = s.period === 'y' ? 'y' : 'm', price = PRICE[s.plan][per], name = PLAN_N[s.plan], date = fmtDate(s.paid_until, lang);
    const txt = kind === 'tg_expiring'
      ? (en ? `⏳ <b>Your ${name} plan ends in 3 days</b> — on ${date}.

Would you like to renew it? The new period will start right after the current one, nothing is lost. If you don’t renew, access simply returns to the free plan — nothing is charged automatically.` : `⏳ <b>Ваш тариф ${name} закінчується через 3 дні</b> — ${date}.

Бажаєте продовжити підписку? Новий період почнеться одразу після поточного, нічого не згорить. Якщо не продовжувати — доступ просто повернеться до безкоштовного тарифу, автоматично нічого не спишеться.`)
      : (en ? `🔔 <b>Your ${name} plan has ended</b> (${date}).

Access has returned to the free plan; your saved matrices, readings and history are still with you. Would you like to renew the subscription?` : `🔔 <b>Термін дії тарифу ${name} закінчився</b> (${date}).

Доступ повернувся до безкоштовного тарифу; збережені матриці, розбори й історія залишаються з вами. Бажаєте продовжити підписку?`);
    const kbd = { reply_markup: { inline_keyboard: [[{ text: en ? `🔁 Renew ${name} · ${per === 'y' ? 'year' : 'month'} — ${price} UAH` : `🔁 Продовжити ${name} · ${per === 'y' ? 'рік' : 'місяць'} — ${price} грн`, callback_data: `b:${s.plan}:${per}` }], [{ text: en ? '💎 Other plans' : '💎 Інші тарифи', callback_data: 'm:plans' }, { text: en ? '📅 My subscription' : '📅 Моя підписка', callback_data: 'm:sub' }]] } };
    let ok = false;
    for (const c of chats) { try { await say(c, txt, kbd); ok = true; } catch (_) {} }
    if (ok) { try { await sb('email_log', { method: 'POST', prefer: 'return=minimal', body: { user_id: s.user_id, email: s.email || null, kind, ref } }); } catch (_) {} out.sent.push(s.user_id + ':' + kind); }
  }
  return out;
}

/* writes the subscription (or adds the pack) for an order, records the payment and notifies the person */
async function activate(o, by) {
  if (o.status === 'done') return { already: true, order: o };
  const u = await findUser(o.email, o.user_id);
  if (!u) { const e = new Error('no_user'); e.code = 'no_user'; throw e; }
  const cur = (await sb(`subscriptions?select=*&user_id=eq.${u.id}`))[0];
  const now = new Date();
  let row;
  if (o.plan === 'pack') {
    row = { user_id: u.id, email: u.email, packs: ((cur && cur.packs) || 0) + 10, pack_reports: ((cur && cur.pack_reports) || 0) + 1, updated_at: now.toISOString() };
    if (!cur) Object.assign(row, { plan: 'free', period: 'm' });
  } else {
    const active = cur && (cur.plan === 'plus' || cur.plan === 'pro') && cur.paid_until && new Date(cur.paid_until) > now;
    /* same plan: extend from the current end date; another plan (upgrade Plus → Pro): starts today, the unused days of the old plan are converted by price */
    const same = active && cur.plan === o.plan;
    const base = same ? new Date(cur.paid_until) : now, until = new Date(base);
    if (o.period === 'y') until.setFullYear(until.getFullYear() + 1); else until.setDate(until.getDate() + 30);
    /* full price paid → the unused days of the old plan are added on top; a reduced amount set by the admin already accounts for them */
    if (active && !same && o.amount >= PRICE[o.plan][o.period === 'y' ? 'y' : 'm']) until.setDate(until.getDate() + creditDays(cur, o.plan, o.period));
    until.setUTCHours(20, 59, 0, 0); // end of that day in Kyiv
    row = { user_id: u.id, email: u.email, plan: o.plan, period: o.period === 'y' ? 'y' : 'm', paid_until: until.toISOString(), auto_renew: false, updated_at: now.toISOString(), started_at: active && cur.started_at ? cur.started_at : now.toISOString() };
  }
  await sb('subscriptions?on_conflict=user_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: row });
  await sb('payments', { method: 'POST', prefer: 'return=minimal', body: { user_id: u.id, email: u.email, amount: o.amount, kind: o.plan === 'pack' ? 'pack' : 'payment', plan: o.plan === 'pack' ? null : o.plan, period: o.plan === 'pack' ? null : row.period, provider: 'telegram', provider_ref: o.id, note: by ? 'підключено: ' + by : null } });
  if (o.tg_chat) await linkChat(o.tg_chat, u.id);
  const done = await updOrder(o.id, { status: 'done', user_id: u.id, email: u.email, paid_until: row.paid_until || null });
  try { await sb('admin_log', { method: 'POST', prefer: 'return=minimal', body: { admin_email: by || 'telegram', action: 'підписка підключена (заявка ' + o.id + ')', target_user: u.id, target_email: u.email, details: { plan: o.plan, period: o.period, amount: o.amount, until: row.paid_until || null } } }); } catch (_) {}
  const n = await notify({ user_id: u.id, email: u.email, name: (u.profile && u.profile.name) || '', plan: o.plan, period: row.period, paid_until: row.paid_until, amount: o.amount, order: done || o, packs: row.packs, pack_reports: row.pack_reports });
  return { order: done || o, sub: row, notified: n };
}

/* «your subscription is active until …»: Telegram (if the person has talked to the bot) + the paid_plan / paid_pack email */
async function notify(x) {
  const out = { tg: false, email: false };
  let o = x.order;
  if (!o || !o.tg_chat) {
    const q = x.user_id ? `user_id=eq.${x.user_id}` : `email=ilike.${encodeURIComponent(String(x.email || '').replace(/[%_]/g, '\\$&'))}`;
    try { o = (await sb(`pay_orders?select=*&${q}&tg_chat=not.is.null&order=updated_at.desc&limit=1`))[0] || o; } catch (_) {}
  }
  const lang = (o && o.lang) || 'uk', en = lang === 'en';
  if (o && o.tg_chat && TOKEN) {
    const txt = x.plan === 'pack'
      ? (en ? `✅ <b>Pack added</b> to your account ${esc(x.email)}: 10 AI requests + 1 matrix reading. It never expires.\n\nOpen CODE: ${ORIGIN}/en/account` : `✅ <b>Пакет додано</b> до акаунта ${esc(x.email)}: 10 запитів до ШІ + 1 розбір матриці. Пакет не згорає.\n\nВідкрити CODE: ${ORIGIN}/kabinet`)
      : (en ? `✅ <b>${PLAN_N[x.plan]} is active!</b>\n\nAccount: ${esc(x.email)}\nValid until: <b>${fmtDate(x.paid_until, 'en')}</b>\n\nYour limits and balance are in the account → «Subscription»: ${ORIGIN}/en/account\nThank you for choosing CODE ✦` : `✅ <b>Тариф ${PLAN_N[x.plan]} активовано!</b>\n\nКабінет: ${esc(x.email)}\nДіє до: <b>${fmtDate(x.paid_until, 'uk')}</b>\n\nЛіміти й залишок запитів — у кабінеті → «Підписка»: ${ORIGIN}/kabinet\nДякуємо, що обрали CODE ✦`);
    try { await say(o.tg_chat, txt); out.tg = true; } catch (_) {}
  }
  if (process.env.RESEND_API_KEY && x.email) {
    try {
      const { render, merge } = require('./_emails.js');
      const { sendMail } = require('./email.js');
      const tpls = merge(((await sb('admin_settings?select=value&key=eq.emails'))[0] || {}).value || []);
      const id = x.plan === 'pack' ? 'paid_pack' : 'paid_plan', tpl = tpls.find(t => t.id === id && t.on !== false);
      if (tpl) {
        await sendMail(x.email, render(tpl, { name: (x.name || 'друже').split(' ')[0], email: x.email, plan: PLAN_N[x.plan] && typeof PLAN_N[x.plan] === 'string' ? PLAN_N[x.plan] : 'Пакет', period: x.period === 'y' ? 'рік' : 'місяць', amount: String(x.amount || ''), paid_until: x.paid_until ? fmtDate(x.paid_until, 'uk') : '', pack: '10 запитів до ШІ + 1 персональний розбір матриці', cabinet_url: ORIGIN + '/kabinet', site_url: ORIGIN }));
        try { await sb('email_log', { method: 'POST', prefer: 'return=minimal', body: { user_id: x.user_id || null, email: x.email, kind: id, ref: (o && o.id) || String(x.paid_until || Date.now()).slice(0, 16) } }); } catch (_) {}
        out.email = true;
      }
    } catch (e) { out.emailError = String(e.message || e).slice(0, 160); }
  }
  return out;
}

/* bot texts (Ukrainian / English by the site language of the order) */
function T(lang) {
  const en = lang === 'en';
  return en ? {
    hello: o => `Hi! This is CODE ✦\n\nYour order: <b>${orderLine(o, 'en')}</b>\nAccount: <b>${o.email ? esc(o.email) : 'you’ll enter it after paying'}</b>`,
    gotReceipt: 'Receipt received 👍',
    req: (o, s) => `💳 <b>Payment</b>\n\nAmount: <b>${o.amount} UAH</b>\n${payUrl(o, s) ? 'Press «Pay» below — a secure monobank page opens with the amount already filled in. You can pay with any bank card, Apple Pay or Google Pay.' : ''}${s.requisites ? `\n\n${payUrl(o, s) ? 'Or by bank details:' : 'Payment details:'}\n${esc(s.requisites)}` : ''}${!payUrl(o, s) && !s.requisites ? 'The administrator will send the payment details here shortly.' : ''}\n\nAfter paying, <b>send a screenshot or PDF of the receipt here</b>.`,
    pay: o => `💳 Pay ${o.amount} UAH`,
    reqWait: `We have received your order. The payment details will arrive in this chat shortly.`,
    askEmail: o => `Receipt received 👍\n\nWe will activate the subscription for the account <b>${esc(o.email || '—')}</b>. Is that the email you use to sign in to CODE?`,
    yes: '✅ Yes, correct', other: '✏️ Another email',
    typeEmail: `Send the email you use to sign in to CODE (one message, e.g. name@gmail.com).`,
    badEmail: `That doesn’t look like an email. Please send it like name@gmail.com.`,
    noAccount: e => `There is no CODE account with ${esc(e)} yet. Sign up on the site with this email (or send the email you used), then send it here again.`,
    thanks: (o, s) => `Thank you! 🙏 We will check the payment and activate <b>${planName(o, 'en')}</b> for <b>${esc(o.email)}</b> within <b>${s.hours || 12} hours</b> (usually sooner).\n\nYou will get a message here and an email as soon as it is active.`,
    needReceipt: `Please send the receipt as a photo, screenshot or PDF.`,
    noOrder: `Hi! To choose a plan, open CODE → «Plans» and press «Choose»; the bot will receive your order automatically.\n${ORIGIN}/en/account`,
    unknown: `This order was not found. Please choose a plan on the site again: ${ORIGIN}/en/account`,
    already: o => `Order #${o.id} is already activated ✅`,
    rejected: o => `Unfortunately we couldn’t confirm the payment for order #${o.id}. Please reply here with details or write to code.matrix.support@gmail.com — we will sort it out.`,
    relayed: `Message sent to the administrator. The reply will come here.`
  } : {
    hello: o => `Вітаємо! Це CODE ✦\n\nВаша заявка: <b>${orderLine(o, 'uk')}</b>\nКабінет: <b>${o.email ? esc(o.email) : 'вкажете після оплати'}</b>`,
    gotReceipt: 'Квитанцію отримано 👍',
    req: (o, s) => `💳 <b>Оплата</b>\n\nСума: <b>${o.amount} грн</b>\n${payUrl(o, s) ? 'Натисніть «Оплатити» нижче — відкриється захищена сторінка monobank, сума вже підставлена. Можна платити карткою будь-якого банку, Apple Pay або Google Pay.' : ''}${s.requisites ? `\n\n${payUrl(o, s) ? 'Або за реквізитами:' : 'Реквізити:'}\n${esc(s.requisites)}` : ''}${!payUrl(o, s) && !s.requisites ? 'Адміністратор надішле реквізити сюди найближчим часом.' : ''}\n\nПісля оплати <b>надішліть сюди скріншот або PDF квитанції</b>.`,
    pay: o => `💳 Оплатити ${o.amount} грн`,
    reqWait: `Заявку отримано. Реквізити для оплати прийдуть у цей чат найближчим часом.`,
    askEmail: o => `Квитанцію отримано 👍\n\nПідписку підключимо на кабінет <b>${esc(o.email || '—')}</b>. Це email, з яким ви входите в CODE?`,
    yes: '✅ Так, вірно', other: '✏️ Інший email',
    typeEmail: `Надішліть email, з яким ви входите в CODE (одним повідомленням, напр. name@gmail.com).`,
    badEmail: `Схоже, це не email. Надішліть, будь ласка, у вигляді name@gmail.com.`,
    noAccount: e => `Кабінету CODE з email ${esc(e)} ще немає. Зареєструйтеся на сайті з цим email (або надішліть той, з яким реєструвалися) — і надішліть його сюди ще раз.`,
    thanks: (o, s) => `Дякуємо! 🙏 Перевіримо оплату й підключимо <b>${planName(o, 'uk')}</b> на <b>${esc(o.email)}</b> протягом <b>${s.hours || 12} годин</b> (зазвичай швидше).\n\nЯк тільки підписку буде активовано, ви отримаєте повідомлення тут і лист на пошту.`,
    needReceipt: `Надішліть, будь ласка, квитанцію фото, скріншотом або PDF-файлом.`,
    noOrder: `Вітаємо! Щоб оформити тариф, відкрийте CODE → «Тарифи» і натисніть «Оформити» — бот отримає вашу заявку автоматично.\n${ORIGIN}/kabinet`,
    unknown: `Таку заявку не знайдено. Оберіть тариф на сайті ще раз: ${ORIGIN}/kabinet`,
    already: o => `Заявку #${o.id} вже виконано — підписка активна ✅`,
    rejected: o => `На жаль, ми не змогли підтвердити оплату за заявкою #${o.id}. Напишіть сюди подробиці або на code.matrix.support@gmail.com — розберемося.`,
    relayed: `Повідомлення передано адміністратору. Відповідь прийде сюди.`
  };
}

module.exports = { tgReminders, profile, creditDays, isActive, linkChat, chatUser, linkSig, linkParam, createOrder, payUrl, SB_URL, SB_KEY, SERVICE, TOKEN, ORIGIN, PRICE, PLAN_N, OPEN, sb, tg, say, esc, settings, saveSettings, WH_SECRET, ADMIN_CODE, newCode, getOrder, updOrder, openOrderForChat, orderLine, planName, fmtDate, findUser, activate, notify, T };
