/* CODE · Telegram bot webhook, served through api/pay.js?tg=1. Telegram calls it for every message to the bot.
   Payments: /start o_CODE (from the site checkout) → payment link → receipt → cabinet email → admin «Activate».
   Menu: my subscription, plans, upgrade, renew, cancel request, support. /start l_<uid>_<sig> (from the cabinet) links the chat to the account. */
const P = require('./_pay.js');
const { sb, tg, say, esc, T } = P;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const EMAIL_IN = /[^@\s<>()"',;:]+@[^@\s<>()"',;:]+\.[a-z]{2,}/i;
const BANNER = P.ORIGIN + '/img/tg-welcome.png';

const isAdmin = (s, chat) => (s.admins || []).map(String).includes(String(chat));
const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
const who = m => { const f = m.from || {}; return { tg_user: f.username || null, tg_name: [f.first_name, f.last_name].filter(Boolean).join(' ') || null }; };
const whoLine = o => [o.tg_user ? '@' + esc(o.tg_user) : '', o.tg_name ? esc(o.tg_name) : ''].filter(Boolean).join(' · ') || '—';
const langOf = m => (m.from && /^en/i.test(m.from.language_code || '') ? 'en' : 'uk');

/* ---------- texts for the menu ---------- */
const M = {
  uk: {
    bSub: '📅 Моя підписка', bPlans: '💎 Тарифи', bHelp: '💬 Підтримка', bMenu: '☰ Меню', bUp: '⬆️ Перейти на Pro', bRenew: '🔁 Продовжити', bCancel: '✖️ Скасувати підписку', bSite: '🌐 Відкрити CODE', bBack: '‹ Меню', bCab: '🔗 Підключити кабінет',
    welcome: 'Вітаємо в <b>CODE</b> ✦\n\nТут можна оформити й оплатити тариф, перевірити, до якого числа діє підписка, продовжити чи підвищити її і написати нам.\n\nОберіть, що вас цікавить 👇',
    kbHint: 'Головне меню завжди під рукою — кнопки внизу 👇',
    menu: u => `☰ <b>Головне меню</b>${u ? `\n\nКабінет: ${esc(u.email)}\n${statusLine(u, 'uk')}` : ''}`,
    noLink: `🔗 <b>Кабінет ще не підключено</b>\n\nЩоб бачити свою підписку тут, відкрийте CODE → Кабінет → «Підписка» → <b>«Підключити Telegram»</b>. Після першої оплати через бота кабінет підключиться автоматично.\n\nОформити тариф можна й без цього — кнопка «Тарифи».`,
    sub: (u, s) => `📅 <b>Ваша підписка</b>\n\nКабінет: ${esc(u.email)}\nТариф: <b>${planTitle(s, 'uk')}</b>${P.isActive(s) ? `\nДіє до: <b>${P.fmtDate(s.paid_until, 'uk')}</b> (${daysWord(daysLeft(s), 'uk')})` : ''}${packLine(s, 'uk')}\n\n${P.isActive(s) ? limitsLine(s.plan, 'uk') + '\n\nАвтоматичних списань немає: після цієї дати доступ просто повернеться до безкоштовного тарифу.' : s && s.plan !== 'free' && s.paid_until ? `Підписка завершилася ${P.fmtDate(s.paid_until, 'uk')}. Поновити можна кнопкою нижче.` : 'Безкоштовно доступні матриця, сумісність, прогноз по роках, довідник арканів і 3 запити до ШІ на старт (далі — 1 на тиждень).'}`,
    plans: `💎 <b>Тарифи CODE</b>\n\n<b>Plus</b> — 199 грн / місяць або 1790 грн / рік (−25%)\n• 100 запитів до ШІ на місяць (Таро, уточнення, питання до матриці)\n• персональний розбір матриці й прогноз на 12 місяців — щомісяця\n\n<b>Pro</b> — 549 грн / місяць або 4990 грн / рік\n• 300 запитів до ШІ на місяць\n• 10 розборів і 10 прогнозів на місяць — і для клієнтів, на будь-які дати\n• PDF без логотипу CODE\n\n<b>Пакет</b> — 149 грн разово\n• 10 запитів до ШІ + 1 розбір матриці, не згорає\n\n<b>Безкоштовно</b>: матриця, сумісність, прогноз по роках, довідник арканів.\n\nОплата разова, без автосписань. Оберіть варіант 👇`,
    buy: { 'plus:m': 'Plus · місяць — 199 грн', 'plus:y': 'Plus · рік — 1790 грн', 'pro:m': 'Pro · місяць — 549 грн', 'pro:y': 'Pro · рік — 4990 грн', 'pack:x': 'Пакет — 149 грн' },
    up: (s, cm, cy) => `⬆️ <b>Перехід на Pro</b>\n\nPro почне діяти одразу після оплати: 300 запитів, 10 розборів і прогнозів на місяць, розбори для клієнтів, PDF без логотипу.\n\nУ вас зараз ${planTitle(s, 'uk')} до ${P.fmtDate(s.paid_until, 'uk')}. Оберіть варіант — ми розрахуємо суму з урахуванням невикористаних днів і надішлемо сюди посилання на оплату.`,
    upPro: 'У вас уже найвищий тариф — Pro ✦ Продовжити його можна кнопкою нижче.',
    cancel: s => `✖️ <b>Скасування підписки</b>\n\nВаш тариф ${planTitle(s, 'uk')} діє до <b>${P.fmtDate(s.paid_until, 'uk')}</b> Автоматичних списань немає — якщо нічого не робити, після цієї дати доступ просто повернеться до безкоштовного тарифу, гроші більше не спишуться.\n\nЯкщо хочете припинити підписку достроково й обговорити повернення коштів за невикористаний період — надішліть запит, адміністратор відповість тут.`,
    cancelNone: 'Активної підписки немає — скасовувати нічого. Автоматичних списань у CODE немає.',
    bCancelReq: 'Надіслати запит на скасування', bKeep: 'Залишити підписку',
    cancelSent: h => `Запит надіслано ✅ Адміністратор відповість тут протягом ${h} годин.`,
    help: 'Напишіть своє питання одним повідомленням — ми передамо його адміністратору, відповідь прийде сюди.\n\nПошта підтримки: code.matrix.support@gmail.com',
    relayed: 'Повідомлення передано адміністратору. Відповідь прийде сюди 💬',
    linked: e => `✅ Кабінет <b>${esc(e)}</b> підключено. Тепер тут видно вашу підписку, і сюди приходитимуть сповіщення про неї.`,
    badLink: 'Посилання недійсне. Відкрийте CODE → Кабінет → «Підписка» → «Підключити Telegram» ще раз.',
    askEmail: '✉️ Надішліть <b>email кабінету CODE</b>, на який підключити підписку. Він має бути зареєстрований на code-matrix.space.',
    useEmail: e => `✅ Підключити на ${e}`,
    orOther: 'Або надішліть інший email у відповідь на це повідомлення 👇',
    emailSaved: e => `Email ${esc(e)} збережено 👍 Тепер надішліть, будь ласка, скріншот або PDF квитанції.`
  },
  en: {
    bSub: '📅 My subscription', bPlans: '💎 Plans', bHelp: '💬 Support', bMenu: '☰ Menu', bUp: '⬆️ Switch to Pro', bRenew: '🔁 Renew', bCancel: '✖️ Cancel subscription', bSite: '🌐 Open CODE', bBack: '‹ Menu', bCab: '🔗 Link account',
    welcome: 'Welcome to <b>CODE</b> ✦\n\nHere you can order and pay for a plan, check how long your subscription is valid, renew or upgrade it and write to us.\n\nChoose what you need 👇',
    kbHint: 'The main menu is always at hand — buttons below 👇',
    menu: u => `☰ <b>Main menu</b>${u ? `\n\nAccount: ${esc(u.email)}\n${statusLine(u, 'en')}` : ''}`,
    noLink: `🔗 <b>Your account isn’t linked yet</b>\n\nTo see your subscription here, open CODE → Account → «Subscription» → <b>«Connect Telegram»</b>. After the first payment through the bot your account is linked automatically.\n\nYou can order a plan without it — press «Plans».`,
    sub: (u, s) => `📅 <b>Your subscription</b>\n\nAccount: ${esc(u.email)}\nPlan: <b>${planTitle(s, 'en')}</b>${P.isActive(s) ? `\nValid until: <b>${P.fmtDate(s.paid_until, 'en')}</b> (${daysWord(daysLeft(s), 'en')})` : ''}${packLine(s, 'en')}\n\n${P.isActive(s) ? limitsLine(s.plan, 'en') + '\n\nNo automatic charges: after this date access simply returns to the free plan.' : s && s.plan !== 'free' && s.paid_until ? `Your subscription ended on ${P.fmtDate(s.paid_until, 'en')}. Renew it with the button below.` : 'Free: the matrix, compatibility, forecast by year, the arcana guide and 3 AI requests to start (then 1 a week).'}`,
    plans: `💎 <b>CODE plans</b>\n\n<b>Plus</b> — 199 UAH / month or 1790 UAH / year (−25%)\n• 100 AI requests a month (Tarot, follow-ups, questions to the matrix)\n• a personal matrix reading and a 12-month forecast — every month\n\n<b>Pro</b> — 549 UAH / month or 4990 UAH / year\n• 300 AI requests a month\n• 10 readings and 10 forecasts a month — also for clients, any birth dates\n• PDF without the CODE logo\n\n<b>Pack</b> — 149 UAH one-time\n• 10 AI requests + 1 matrix reading, never expires\n\n<b>Free</b>: the matrix, compatibility, forecast by year, the arcana guide.\n\nOne-time payments, no automatic charges. Choose 👇`,
    buy: { 'plus:m': 'Plus · month — 199 UAH', 'plus:y': 'Plus · year — 1790 UAH', 'pro:m': 'Pro · month — 549 UAH', 'pro:y': 'Pro · year — 4990 UAH', 'pack:x': 'Pack — 149 UAH' },
    up: (s, cm, cy) => `⬆️ <b>Switch to Pro</b>\n\nPro starts right after payment: 300 requests, 10 readings and forecasts a month, readings for clients, PDF without the logo.\n\nYou now have ${planTitle(s, 'en')} until ${P.fmtDate(s.paid_until, 'en')}. Choose an option — we’ll calculate the amount taking the unused days into account and send the payment link here.`,
    upPro: 'You already have the top plan — Pro ✦ Renew it with the button below.',
    cancel: s => `✖️ <b>Cancel subscription</b>\n\nYour ${planTitle(s, 'en')} is valid until <b>${P.fmtDate(s.paid_until, 'en')}</b>. There are no automatic charges — if you do nothing, access returns to the free plan after this date and nothing is charged.\n\nIf you want to stop it early and discuss a refund for the unused period, send a request — the administrator will reply here.`,
    cancelNone: 'You have no active subscription — nothing to cancel. CODE never charges automatically.',
    bCancelReq: 'Send a cancellation request', bKeep: 'Keep my subscription',
    cancelSent: h => `Request sent ✅ The administrator will reply here within ${h} hours.`,
    help: 'Write your question in one message — we’ll pass it to the administrator and the reply will come here.\n\nSupport email: code.matrix.support@gmail.com',
    relayed: 'Message sent to the administrator. The reply will come here 💬',
    linked: e => `✅ Account <b>${esc(e)}</b> linked. Your subscription is now visible here, and notifications about it will come to this chat.`,
    badLink: 'This link is not valid. Open CODE → Account → «Subscription» → «Connect Telegram» again.',
    askEmail: '✉️ Send the <b>email of your CODE account</b> to activate the subscription for. It must be registered on code-matrix.space.',
    useEmail: e => `✅ Activate for ${e}`,
    orOther: 'Or send another email as a reply to this message 👇',
    emailSaved: e => `Email ${esc(e)} saved 👍 Now please send a screenshot or PDF of the receipt.`
  }
};
const daysLeft = s => Math.max(0, Math.ceil((new Date(s.paid_until) - Date.now()) / 864e5));
const daysWord = (n, lang) => { if (lang === 'en') return `${n} day${n === 1 ? '' : 's'}`; const a = n % 10, b = n % 100; return `${n} ${a === 1 && b !== 11 ? 'день' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'дні' : 'днів'}`; };
const planTitle = (s, lang) => { const en = lang === 'en'; if (!P.isActive(s)) return en ? 'Free' : 'Безкоштовний'; return (s.plan === 'pro' ? 'Pro' : 'Plus') + (en ? (s.period === 'y' ? ' (yearly)' : ' (monthly)') : (s.period === 'y' ? ' (річний)' : ' (місячний)')); };
const packLine = (s, lang) => s && (s.packs || s.pack_reports) ? (lang === 'en' ? `\nPack: ${s.packs || 0} requests, ${s.pack_reports || 0} reading(s) — never expire` : `\nПакет: ${s.packs || 0} запитів, ${s.pack_reports || 0} розбір — не згорають`) : '';
const limitsLine = (plan, lang) => lang === 'en'
  ? (plan === 'pro' ? 'Included: 300 AI requests, 10 readings and 10 forecasts a month, readings for clients, PDF without the logo.' : 'Included: 100 AI requests, 1 matrix reading and 1 12-month forecast a month.')
  : (plan === 'pro' ? 'Входить: 300 запитів до ШІ, 10 розборів і 10 прогнозів на місяць, розбори для клієнтів, PDF без логотипу.' : 'Входить: 100 запитів до ШІ, 1 розбір матриці й 1 прогноз на 12 місяців щомісяця.');
const statusLine = (u, lang) => P.isActive(u.sub) ? (lang === 'en' ? `Plan: ${planTitle(u.sub, 'en')} · until ${P.fmtDate(u.sub.paid_until, 'en')}` : `Тариф: ${planTitle(u.sub, 'uk')} · до ${P.fmtDate(u.sub.paid_until, 'uk')}`) : (lang === 'en' ? 'Plan: Free' : 'Тариф: Безкоштовний');

const mainKb = lang => { const t = M[lang]; return { reply_markup: { keyboard: [[{ text: t.bSub }, { text: t.bPlans }], [{ text: t.bHelp }, { text: t.bMenu }]], resize_keyboard: true, is_persistent: true } }; };
const BTN = {}; ['uk', 'en'].forEach(l => { const t = M[l]; BTN[t.bSub] = 'sub'; BTN[t.bPlans] = 'plans'; BTN[t.bHelp] = 'help'; BTN[t.bMenu] = 'menu'; });

async function toAdmins(s, fn) { for (const a of (s.admins || [])) { try { await fn(a); } catch (_) {} } }

/* ---------- menu screens (edit the message in place when it came from a button) ---------- */
async function screen(chat, text, rows, edit) {
  const extra = { parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } };
  if (edit) { try { return await tg('editMessageText', Object.assign({ chat_id: chat, message_id: edit, text }, extra)); } catch (e) { if (/not modified/.test(e.message)) return; } }
  return tg('sendMessage', Object.assign({ chat_id: chat, text }, extra));
}
async function showMenu(chat, lang, edit) {
  const t = M[lang], u = await P.chatUser(chat), s = u && u.sub, rows = [[{ text: t.bSub, callback_data: 'm:sub' }, { text: t.bPlans, callback_data: 'm:plans' }]];
  if (P.isActive(s)) { if (s.plan === 'plus') rows.push([{ text: t.bUp, callback_data: 'm:up' }]); rows.push([{ text: t.bRenew, callback_data: 'm:renew' }, { text: t.bCancel, callback_data: 'm:cancel' }]); }
  rows.push([{ text: t.bHelp, callback_data: 'm:help' }, { text: t.bSite, url: P.ORIGIN + (lang === 'en' ? '/en/account' : '/kabinet') }]);
  return screen(chat, t.menu(u), rows, edit);
}
async function showSub(chat, lang, edit) {
  const t = M[lang], u = await P.chatUser(chat);
  if (!u) return screen(chat, t.noLink, [[{ text: t.bCab, url: P.ORIGIN + (lang === 'en' ? '/en/account' : '/kabinet') }], [{ text: t.bPlans, callback_data: 'm:plans' }, { text: t.bBack, callback_data: 'm:menu' }]], edit);
  const s = u.sub, rows = [];
  if (P.isActive(s)) { if (s.plan === 'plus') rows.push([{ text: t.bUp, callback_data: 'm:up' }]); rows.push([{ text: t.bRenew, callback_data: 'm:renew' }, { text: t.bCancel, callback_data: 'm:cancel' }]); }
  else if (s && (s.plan === 'plus' || s.plan === 'pro')) rows.push([{ text: t.bRenew, callback_data: 'm:renew' }]);
  rows.push([{ text: t.bPlans, callback_data: 'm:plans' }, { text: t.bBack, callback_data: 'm:menu' }]);
  return screen(chat, t.sub(u, s), rows, edit);
}
async function showPlans(chat, lang, edit) {
  const t = M[lang], u = await P.chatUser(chat), cur = u && P.isActive(u.sub) ? u.sub : null;
  /* with an active plan: the same plan = renew (fixed price), another plan = change (the amount is calculated by the admin) */
  const b = k => { const pl = k.split(':')[0]; let text = t.buy[k];
    if (cur && pl !== 'pack') text = pl === cur.plan ? '🔁 ' + text : '⬆️ ' + text.split(' — ')[0];
    return { text, callback_data: 'b:' + k }; };
  return screen(chat, t.plans + (cur ? (lang === 'en' ? `\n\nYou have ${planTitle(cur, 'en')} until ${P.fmtDate(cur.paid_until, 'en')}: 🔁 renews it, ⬆️ switches the plan (we calculate the amount with your unused days).` : `\n\nУ вас ${planTitle(cur, 'uk')} до ${P.fmtDate(cur.paid_until, 'uk')}: 🔁 — продовжити, ⬆️ — змінити тариф (суму розрахуємо з урахуванням невикористаних днів).`) : ''), [[b('plus:m'), b('plus:y')], [b('pro:m'), b('pro:y')], [b('pack:x')], [{ text: t.bBack, callback_data: 'm:menu' }]], edit);
}
async function showUp(chat, lang, edit) {
  const t = M[lang], u = await P.chatUser(chat), s = u && u.sub;
  if (P.isActive(s) && s.plan === 'pro') return screen(chat, t.upPro, [[{ text: t.bRenew, callback_data: 'm:renew' }], [{ text: t.bBack, callback_data: 'm:menu' }]], edit);
  if (!P.isActive(s)) return showPlans(chat, lang, edit);
  return screen(chat, t.up(s, P.creditDays(s, 'pro', 'm'), P.creditDays(s, 'pro', 'y')), [[{ text: t.buy['pro:m'].split(' — ')[0], callback_data: 'b:pro:m' }, { text: t.buy['pro:y'].split(' — ')[0], callback_data: 'b:pro:y' }], [{ text: t.bBack, callback_data: 'm:menu' }]], edit);
}
async function showCancel(chat, lang, edit) {
  const t = M[lang], u = await P.chatUser(chat), s = u && u.sub;
  if (!P.isActive(s)) return screen(chat, u ? t.cancelNone : t.noLink, [[{ text: t.bBack, callback_data: 'm:menu' }]], edit);
  return screen(chat, t.cancel(s), [[{ text: t.bCancelReq, callback_data: 'x:req' }], [{ text: t.bKeep, callback_data: 'm:menu' }]], edit);
}

/* ---------- payment flow ---------- */
async function adminNew(s, o) {
  const rows = [];
  if (!s.autoReq) rows.push([{ text: '💳 Надіслати реквізити', callback_data: 'q:' + o.id }]);
  rows.push([{ text: '✖️ Скасувати заявку', callback_data: 'c:' + o.id }]);
  await toAdmins(s, a => say(a, `🆕 <b>Нова заявка ${P.orderLine(o, 'uk')}</b>\nКабінет: ${esc(o.email || '— (вкаже після оплати)')}\nTelegram: ${whoLine(o)}\n${s.autoReq ? 'Посилання на оплату надіслано автоматично. Чекаємо квитанцію.' : 'Натисніть, щоб надіслати реквізити.'}`, kb(rows)));
}
async function adminReceipt(s, o) {
  const cap = `🧾 <b>Квитанція · ${P.orderLine(o, 'uk')}</b>\nКабінет: <b>${esc(o.email || '—')}</b>${o.user_id ? ' ✓ зареєстрований' : ' ⚠️ акаунт не знайдено'}\nTelegram: ${whoLine(o)}\n\nПеревірте надходження і підключіть. Відповідь на це повідомлення піде клієнту.`;
  const m = kb([[{ text: '✅ Підключити', callback_data: 'a:' + o.id }, { text: '❌ Відхилити', callback_data: 'r:' + o.id }]]);
  await toAdmins(s, a => o.receipt_type === 'photo'
    ? tg('sendPhoto', Object.assign({ chat_id: a, photo: o.receipt_file, caption: cap, parse_mode: 'HTML' }, m))
    : o.receipt_file ? tg('sendDocument', Object.assign({ chat_id: a, document: o.receipt_file, caption: cap, parse_mode: 'HTML' }, m)) : say(a, cap, m));
}
async function sendReq(s, o) {
  const t = T(o.lang), url = P.payUrl(o, s);
  await say(o.tg_chat, t.req(o, s), url ? kb([[{ text: t.pay(o), url }]]) : undefined);
  return P.updOrder(o.id, { status: o.status === 'started' || o.status === 'new' ? 'req_sent' : o.status });
}
/* greet the order, send the payment link, tell the admin (once) */
async function startOrder(s, o, chat, m, first) {
  const t = T(o.lang), en = o.lang === 'en';
  if (o.user_id) await P.linkChat(chat, o.user_id);
  let cur = null; if (o.user_id && o.kind !== 'new') { try { cur = (await sb(`subscriptions?select=*&user_id=eq.${o.user_id}`))[0]; } catch (_) {} }
  const upWait = o.kind === 'upgrade' && o.status === 'started';
  let cap = t.hello(o);
  if (o.kind === 'renew' && P.isActive(cur)) cap += en ? `\n\n🔁 Renewal: the new period starts after ${P.fmtDate(cur.paid_until, 'en')}, nothing is lost.` : `\n\n🔁 Продовження: новий період почнеться після ${P.fmtDate(cur.paid_until, 'uk')}, нічого не згорить.`;
  if (upWait) cap = en
    ? `Hi! This is CODE ✦\n\nOrder <b>#${o.id}</b>: switch to <b>${P.planName(o, 'en')} · ${o.period === 'y' ? 'year' : 'month'}</b>${P.isActive(cur) ? `\nNow: ${cur.plan === 'pro' ? 'Pro' : 'Plus'} until ${P.fmtDate(cur.paid_until, 'en')}` : ''}\n\nWe’ll calculate the amount taking your current subscription into account and send the payment link here within ${s.hours || 12} hours (usually sooner).`
    : `Вітаємо! Це CODE ✦\n\nЗаявка <b>#${o.id}</b>: перехід на <b>${P.planName(o, 'uk')} · ${o.period === 'y' ? 'рік' : 'місяць'}</b>${P.isActive(cur) ? `\nЗараз: ${cur.plan === 'pro' ? 'Pro' : 'Plus'} до ${P.fmtDate(cur.paid_until, 'uk')}` : ''}\n\nМи розрахуємо суму з урахуванням вашої поточної підписки й надішлемо сюди посилання на оплату протягом ${s.hours || 12} годин (зазвичай швидше).`;
  try { await tg('sendPhoto', Object.assign({ chat_id: chat, photo: BANNER, caption: cap, parse_mode: 'HTML' }, mainKb(o.lang))); }
  catch (_) { await say(chat, cap, mainKb(o.lang)); }
  if (upWait) { if (first) await adminUpgrade(s, o, cur); return; }
  if (s.autoReq) o = await sendReq(s, o); else await say(chat, t.reqWait);
  if (first) await adminNew(s, o);
}
/* plan change while another plan is active: the admin decides the amount (Reply with a number, or the full-price button) */
async function adminUpgrade(s, o, cur) {
  const left = P.isActive(cur) ? Math.max(0, Math.ceil((new Date(cur.paid_until) - Date.now()) / 864e5)) : 0;
  await toAdmins(s, a => say(a, `⬆️ <b>Зміна тарифу #${o.id}</b>\nКабінет: ${esc(o.email || '—')}\nЗараз: ${P.isActive(cur) ? `${cur.plan === 'pro' ? 'Pro' : 'Plus'} (${cur.period === 'y' ? 'річний' : 'місячний'}) до ${P.fmtDate(cur.paid_until, 'uk')}, лишилось ${left} дн.` : 'активної підписки немає'}\nХоче: <b>${P.planName(o, 'uk')} · ${o.period === 'y' ? 'рік' : 'місяць'}</b> (повна ціна ${P.PRICE[o.plan][o.period || 'm']} грн)\nTelegram: ${whoLine(o)}\n\n<b>Відповідайте (Reply) на це повідомлення сумою</b>, напр. <code>350</code> — бот надішле клієнту посилання на оплату цієї суми. Після оплати ${P.planName(o, 'uk')} почне діяти одразу, а невикористані дні поточного тарифу автоматично перерахуються за ціною (дату завжди можна виправити в адмінці).`, kb([[{ text: `💳 Повна ціна — ${P.PRICE[o.plan][o.period || 'm']} грн`, callback_data: 'q:' + o.id }], [{ text: '✖️ Скасувати заявку', callback_data: 'c:' + o.id }]])));
}
async function askEmail(o) {
  const t = M[o.lang === 'en' ? 'en' : 'uk'];
  if (o.email) {
    await say(o.tg_chat, T(o.lang).gotReceipt + '\n\n' + t.askEmail, kb([[{ text: t.useEmail(o.email), callback_data: 'ey:' + o.id }]]));
    return say(o.tg_chat, t.orOther, { reply_markup: { force_reply: true, input_field_placeholder: 'name@gmail.com' } });
  }
  return say(o.tg_chat, T(o.lang).gotReceipt + '\n\n' + t.askEmail, { reply_markup: { force_reply: true, input_field_placeholder: 'name@gmail.com' } });
}
async function confirmed(s, o) {
  const u = await P.findUser(o.email, o.user_id);
  o = await P.updOrder(o.id, { status: 'review', user_id: u ? u.id : o.user_id, email: u ? u.email : o.email });
  await say(o.tg_chat, T(o.lang).thanks(o, s), mainKb(o.lang));
  await adminReceipt(s, o);
}
/* an email typed by the person: must belong to a registered CODE account */
async function takeEmail(s, o, raw) {
  const t = T(o.lang), e = String(raw || '').trim();
  if (!EMAIL.test(e)) return say(o.tg_chat, t.badEmail, { reply_markup: { force_reply: true, input_field_placeholder: 'name@gmail.com' } });
  const u = await P.findUser(e, null);
  if (!u) return say(o.tg_chat, t.noAccount(e), { reply_markup: { force_reply: true, input_field_placeholder: 'name@gmail.com' } });
  const x = await P.updOrder(o.id, { email: u.email, user_id: u.id });
  if (!x.receipt_file) return say(o.tg_chat, M[o.lang === 'en' ? 'en' : 'uk'].emailSaved(u.email));
  return confirmed(s, x);
}
async function buy(s, chat, lang, key, m) {
  const [plan, per] = key.split(':'); if (!['plus', 'pro', 'pack'].includes(plan)) return;
  const u = await P.chatUser(chat);
  let o = await P.createOrder({ uid: u && u.id, email: u && u.email, plan, period: per, lang, chat });
  const first = !o.tg_chat || o.status === 'new';
  o = await P.updOrder(o.id, Object.assign({ tg_chat: chat, status: o.status === 'new' ? 'started' : o.status }, m ? who(m) : {}));
  return startOrder(s, o, chat, m, first);
}

/* ---------- incoming messages ---------- */
async function onMessage(s, m) {
  const chat = m.chat.id, text = (m.text || '').trim(), admin = isAdmin(s, chat), lang = langOf(m);

  const am = /^\/admin(?:@\w+)?\s+(\S+)/i.exec(text);
  if (am) {
    if (am[1].toUpperCase() !== P.ADMIN_CODE()) return say(chat, 'Код не підходить. Скопіюйте його з адмінки → «Заявки · Telegram».');
    await P.saveSettings({ admins: [...new Set([...(s.admins || []).map(String), String(chat)])] });
    return say(chat, '✅ Готово! Цей чат підключено як адміністратора CODE. Сюди приходитимуть нові заявки, квитанції з кнопками «Підключити» / «Відхилити», запити на скасування й питання клієнтів. Щоб відповісти клієнту — відповідайте (Reply) на його повідомлення.');
  }
  if (/^\/id\b/.test(text)) return say(chat, `Chat ID: <code>${chat}</code>`);

  /* admin replies to an order / support message → relayed to the client */
  if (admin && m.reply_to_message) {
    const src = (m.reply_to_message.text || m.reply_to_message.caption || '');
    const id = (/#([A-Z2-9]{6})\b/.exec(src) || [])[1], cid = (/🆔\s?(-?\d+)/.exec(src) || [])[1];
    const o = id ? await P.getOrder(id) : null, to = (o && o.tg_chat) || cid;
    const amt = /^\s*(\d{1,6})(?:[.,]\d{1,2})?\s*(?:грн|uah|₴)?\s*$/i.exec(text);
    if (o && amt && ['started', 'req_sent', 'need_email'].includes(o.status)) {
      if (!o.tg_chat) return say(chat, 'Клієнт ще не відкрив бота.');
      const x = await P.updOrder(o.id, { amount: parseInt(amt[1], 10), status: o.status === 'started' ? 'started' : o.status });
      await sendReq(s, x);
      return say(chat, `💳 Посилання на оплату ${x.amount} грн надіслано клієнту (#${o.id}).`);
    }
    if (to) {
      if (m.photo) await tg('sendPhoto', { chat_id: to, photo: m.photo[m.photo.length - 1].file_id, caption: m.caption || '' });
      else if (m.document) await tg('sendDocument', { chat_id: to, document: m.document.file_id, caption: m.caption || '' });
      else if (text) await say(to, `💬 <b>CODE:</b> ${esc(text)}`);
      return say(chat, `↪️ Надіслано клієнту${o ? ` (#${o.id})` : ''}.`);
    }
  }

  const st = /^\/start(?:@\w+)?(?:\s+(\S+))?/.exec(text);
  if (st) {
    const arg = st[1] || '';
    const oc = /^o_([A-Za-z0-9]{6})$/.exec(arg);
    if (oc) {
      let o = await P.getOrder(oc[1]);
      if (!o) return say(chat, T(lang).unknown, mainKb(lang));
      if (o.status === 'done') return say(chat, T(o.lang).already(o), mainKb(o.lang));
      const first = !o.tg_chat || o.status === 'new';
      o = await P.updOrder(o.id, Object.assign({ tg_chat: chat, status: ['new', 'cancelled', 'rejected'].includes(o.status) ? 'started' : o.status }, who(m)));
      return startOrder(s, o, chat, m, first);
    }
    const lc = /^l_([0-9a-f-]{36})_([0-9a-f]{10})$/.exec(arg);
    if (lc) {
      if (lc[2] !== P.linkSig(lc[1])) return say(chat, M[lang].badLink, mainKb(lang));
      const u = await P.findUser('', lc[1]); if (!u) return say(chat, M[lang].badLink, mainKb(lang));
      await P.linkChat(chat, u.id);
      await say(chat, M[lang].linked(u.email), mainKb(lang));
      return showSub(chat, lang);
    }
    try { await tg('sendPhoto', Object.assign({ chat_id: chat, photo: BANNER, caption: M[lang].welcome, parse_mode: 'HTML' }, mainKb(lang))); }
    catch (_) { await say(chat, M[lang].welcome, mainKb(lang)); }
    return showMenu(chat, lang);
  }
  if (/^\/menu\b/.test(text) || BTN[text] === 'menu') return showMenu(chat, lang);
  if (/^\/sub\b/.test(text) || BTN[text] === 'sub') return showSub(chat, lang);
  if (/^\/plans\b/.test(text) || BTN[text] === 'plans') return showPlans(chat, lang);
  if (/^\/help\b/.test(text) || BTN[text] === 'help') return say(chat, M[lang].help, mainKb(lang));

  const o = await P.openOrderForChat(chat);
  if (o) {
    const t = T(o.lang);
    /* receipt (an email in its caption is taken straight away) */
    const photo = m.photo && m.photo[m.photo.length - 1], doc = m.document;
    if (photo || doc) {
      const was = o.status, capEmail = ((m.caption || '').match(EMAIL_IN) || [])[0];
      let x = await P.updOrder(o.id, { receipt_file: photo ? photo.file_id : doc.file_id, receipt_type: photo ? 'photo' : 'document', status: was === 'review' ? 'review' : 'need_email' });
      if (was === 'review') { await say(chat, t.thanks(x, s)); return adminReceipt(s, x); }
      if (capEmail) return takeEmail(s, x, capEmail);
      return askEmail(x);
    }
    /* an email: after the receipt, in reply to the bot's question, or typed before paying */
    const em = (text.match(EMAIL_IN) || [])[0];
    if (o.status === 'need_email' && text) return takeEmail(s, o, em || text);
    if (em && ['started', 'req_sent', 'receipt'].includes(o.status)) return takeEmail(s, o, em);
    if (text) {
      await toAdmins(s, a => say(a, `💬 <b>#${o.id}</b> · ${whoLine(o)}\n${esc(text)}\n\n<i>Відповідайте (Reply) на це повідомлення — відповідь піде клієнту.</i>`));
      return say(chat, o.status === 'req_sent' || o.status === 'started' ? t.relayed + '\n\n' + t.needReceipt : t.relayed);
    }
    return;
  }

  if (admin) return say(chat, 'Відкритих заявок у цьому чаті немає. Заявки й питання клієнтів приходять сюди — відповідайте на них через Reply.');
  /* no order: a question for support */
  if (text || m.photo || m.document) {
    const u = await P.chatUser(chat), f = m.from || {};
    const head = `💬 <b>Питання в підтримку</b>\n${u ? `Кабінет: ${esc(u.email)} · ${statusLine(u, 'uk')}\n` : ''}Telegram: ${[f.username ? '@' + esc(f.username) : '', esc([f.first_name, f.last_name].filter(Boolean).join(' '))].filter(Boolean).join(' · ') || '—'}\n🆔 ${chat}`;
    await toAdmins(s, async a => {
      if (m.photo) await tg('sendPhoto', { chat_id: a, photo: m.photo[m.photo.length - 1].file_id, caption: head + (m.caption ? '\n\n' + esc(m.caption) : ''), parse_mode: 'HTML' });
      else if (m.document) await tg('sendDocument', { chat_id: a, document: m.document.file_id, caption: head + (m.caption ? '\n\n' + esc(m.caption) : ''), parse_mode: 'HTML' });
      else await say(a, `${head}\n\n${esc(text)}\n\n<i>Відповідайте (Reply) — відповідь піде клієнту.</i>`);
    });
    return say(chat, M[lang].relayed, mainKb(lang));
  }
}

async function onCallback(s, q) {
  const chat = q.message && q.message.chat.id, mid = q.message && q.message.message_id, data = String(q.data || ''), [act, id, per] = data.split(':');
  const lang = q.from && /^en/i.test(q.from.language_code || '') ? 'en' : 'uk';
  const ack = text => tg('answerCallbackQuery', { callback_query_id: q.id, text: text || '' }).catch(() => {});

  /* menu */
  if (act === 'm') {
    await ack();
    if (id === 'menu') return showMenu(chat, lang, mid);
    if (id === 'sub') return showSub(chat, lang, mid);
    if (id === 'plans') return showPlans(chat, lang, mid);
    if (id === 'up') return showUp(chat, lang, mid);
    if (id === 'cancel') return showCancel(chat, lang, mid);
    if (id === 'help') return say(chat, M[lang].help, mainKb(lang));
    if (id === 'renew') { const u = await P.chatUser(chat), sb_ = u && u.sub; if (!sb_ || !(sb_.plan === 'plus' || sb_.plan === 'pro')) return showPlans(chat, lang, mid); return buy(s, chat, lang, `${sb_.plan}:${sb_.period === 'y' ? 'y' : 'm'}`, q); }
    return;
  }
  if (act === 'b') { await ack(); return buy(s, chat, lang, `${id}:${per || 'm'}`, q); }
  if (act === 'x' && id === 'req') {
    const u = await P.chatUser(chat); await ack();
    if (!u || !P.isActive(u.sub)) return showCancel(chat, lang, mid);
    const f = q.from || {};
    await toAdmins(s, a => say(a, `🚫 <b>Запит на скасування підписки</b>\nКабінет: ${esc(u.email)}\n${statusLine(u, 'uk')}\nTelegram: ${f.username ? '@' + esc(f.username) : esc(f.first_name || '—')}\n🆔 ${chat}\n\n<i>Змініть підписку в адмінці (картка користувача) і відповідайте (Reply) на це повідомлення — відповідь піде клієнту.</i>`));
    return screen(chat, M[lang].cancelSent(s.hours || 12), [[{ text: M[lang].bBack, callback_data: 'm:menu' }]], mid);
  }

  const o = id && await P.getOrder(id);
  if (!o) return ack(lang === 'en' ? 'Order not found' : 'Заявку не знайдено');
  const t = T(o.lang);

  /* client: «activate for this email» */
  if (act === 'ey') {
    if (String(o.tg_chat) !== String(chat)) return ack();
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await ack();
    if (o.status === 'done') return say(chat, t.already(o));
    return takeEmail(s, o, o.email);
  }

  /* admin buttons */
  if (!isAdmin(s, chat)) return ack('Лише для адміністратора');
  const by = 'Telegram' + (q.from && q.from.username ? ' @' + q.from.username : '');
  const close = async line => {
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await say(chat, line, { reply_to_message_id: mid });
  };
  if (act === 'q') { if (!o.tg_chat) return ack('Клієнт ще не відкрив бота'); await sendReq(s, o); await ack('Надіслано'); return close(`💳 Посилання на оплату надіслано клієнту (#${o.id}).`); }
  if (act === 'c') { await P.updOrder(o.id, { status: 'cancelled' }); await ack('Скасовано'); return close(`✖️ Заявку #${o.id} скасовано.`); }
  if (act === 'r') {
    if (o.status === 'done') return ack('Вже підключено');
    await P.updOrder(o.id, { status: 'rejected' }); if (o.tg_chat) await say(o.tg_chat, t.rejected(o)).catch(() => {});
    await ack('Відхилено'); return close(`❌ Заявку #${o.id} відхилено, клієнта повідомлено. Відповідайте на це повідомлення, щоб написати йому.`);
  }
  if (act === 'a') {
    try {
      const r = await P.activate(o, by);
      if (r.already) { await ack('Вже підключено'); return close(`✅ #${o.id} вже було підключено.`); }
      await ack('Підключено');
      const until = r.sub.paid_until ? ' до ' + P.fmtDate(r.sub.paid_until, 'uk') : ' (пакет додано)';
      return close(`✅ <b>#${o.id} підключено</b>: ${esc(r.order.email)}${until}\nСповіщення клієнту: Telegram ${r.notified.tg ? '✓' : '—'} · email ${r.notified.email ? '✓' : '— (' + (process.env.RESEND_API_KEY ? 'не надіслано' : 'пошта ще не підключена') + ')'}`);
    } catch (e) {
      await ack('Помилка');
      return say(chat, e.code === 'no_user' ? `⚠️ #${o.id}: кабінет з email ${esc(o.email || '—')} не знайдено. Напишіть клієнту (Reply на квитанцію) або підключіть вручну в адмінці.` : `⚠️ Не вдалося підключити #${o.id}: ${esc(e.message)}`);
    }
  }
  return ack();
}

module.exports = async (req, res) => {
  const ok = () => { res.statusCode = 200; res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); };
  if (req.method !== 'POST') { res.statusCode = 200; return res.end('CODE bot'); }
  if (!P.TOKEN || req.headers['x-telegram-bot-api-secret-token'] !== P.WH_SECRET()) { res.statusCode = 401; return res.end('no'); }
  let u = req.body || {}; if (typeof u === 'string') { try { u = JSON.parse(u); } catch (_) { u = {}; } }
  try {
    const s = await P.settings();
    if (u.message && u.message.chat && u.message.chat.type === 'private') await onMessage(s, u.message);
    else if (u.callback_query) await onCallback(s, u.callback_query);
  } catch (e) {
    try { const chat = (u.message && u.message.chat.id) || (u.callback_query && u.callback_query.message && u.callback_query.message.chat.id); if (chat) await say(chat, e.code === 'no_table' ? 'Бот ще налаштовується. Спробуйте трохи пізніше або напишіть на code.matrix.support@gmail.com.' : 'Сталася помилка. Спробуйте ще раз або напишіть на code.matrix.support@gmail.com.'); } catch (_) {}
  }
  return ok();
};
