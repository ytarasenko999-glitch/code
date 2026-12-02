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
    const base = active ? new Date(cur.paid_until) : now, until = new Date(base);
    if (o.period === 'y') until.setFullYear(until.getFullYear() + 1); else until.setDate(until.getDate() + 30);
    until.setUTCHours(20, 59, 0, 0); // end of that day in Kyiv
    row = { user_id: u.id, email: u.email, plan: o.plan, period: o.period === 'y' ? 'y' : 'm', paid_until: until.toISOString(), auto_renew: false, updated_at: now.toISOString(), started_at: active && cur.started_at ? cur.started_at : now.toISOString() };
  }
  await sb('subscriptions?on_conflict=user_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: row });
  await sb('payments', { method: 'POST', prefer: 'return=minimal', body: { user_id: u.id, email: u.email, amount: o.amount, kind: o.plan === 'pack' ? 'pack' : 'payment', plan: o.plan === 'pack' ? null : o.plan, period: o.plan === 'pack' ? null : row.period, provider: 'telegram', provider_ref: o.id, note: by ? 'підключено: ' + by : null } });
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
    hello: o => `Hi! This is the CODE payment bot ✦\n\nYour order: <b>${orderLine(o, 'en')}</b>\nAccount: <b>${esc(o.email || '—')}</b>`,
    req: (o, s) => `💳 <b>Payment</b>\n\nAmount: <b>${o.amount} UAH</b>\n${payUrl(o, s) ? 'Press «Pay» below — a secure monobank page opens with the amount already filled in. You can pay with any bank card, Apple Pay or Google Pay.' : ''}${s.requisites ? `\n\n${payUrl(o, s) ? 'Or by bank details:' : 'Payment details:'}\n${esc(s.requisites)}` : ''}${!payUrl(o, s) && !s.requisites ? 'The administrator will send the payment details here shortly.' : ''}\n\nIn the payment comment please write: <code>${esc((s.purpose || '').replace('{code}', '#' + o.id))}</code>\n\nAfter paying, <b>send a screenshot or PDF of the receipt here</b>.`,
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
    hello: o => `Вітаємо! Це бот оплати CODE ✦\n\nВаша заявка: <b>${orderLine(o, 'uk')}</b>\nКабінет: <b>${esc(o.email || '—')}</b>`,
    req: (o, s) => `💳 <b>Оплата</b>\n\nСума: <b>${o.amount} грн</b>\n${payUrl(o, s) ? 'Натисніть «Оплатити» нижче — відкриється захищена сторінка monobank, сума вже підставлена. Можна платити карткою будь-якого банку, Apple Pay або Google Pay.' : ''}${s.requisites ? `\n\n${payUrl(o, s) ? 'Або за реквізитами:' : 'Реквізити:'}\n${esc(s.requisites)}` : ''}${!payUrl(o, s) && !s.requisites ? 'Адміністратор надішле реквізити сюди найближчим часом.' : ''}\n\nУ коментарі до платежу напишіть, будь ласка: <code>${esc((s.purpose || '').replace('{code}', '#' + o.id))}</code>\n\nПісля оплати <b>надішліть сюди скріншот або PDF квитанції</b>.`,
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

module.exports = { payUrl, SB_URL, SB_KEY, SERVICE, TOKEN, ORIGIN, PRICE, PLAN_N, OPEN, sb, tg, say, esc, settings, saveSettings, WH_SECRET, ADMIN_CODE, newCode, getOrder, updOrder, openOrderForChat, orderLine, planName, fmtDate, findUser, activate, notify, T };
