/* CODE · Telegram bot webhook (payments), served through api/pay.js?tg=1. Telegram calls it for every message to the bot.
   Connected from the admin panel → «Оплати · Telegram» → «Підключити бота» (sets the webhook with a secret). */
const P = require('./_pay.js');
const { sb, tg, say, esc, T } = P;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

const isAdmin = (s, chat) => (s.admins || []).map(String).includes(String(chat));
const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
const who = m => { const f = m.from || {}; return { tg_user: f.username || null, tg_name: [f.first_name, f.last_name].filter(Boolean).join(' ') || null }; };
const whoLine = o => [o.tg_user ? '@' + esc(o.tg_user) : '', o.tg_name ? esc(o.tg_name) : ''].filter(Boolean).join(' · ') || '—';

async function toAdmins(s, fn) { for (const a of (s.admins || [])) { try { await fn(a); } catch (_) {} } }

async function adminNew(s, o) {
  const rows = [];
  if (!s.autoReq) rows.push([{ text: '💳 Надіслати реквізити', callback_data: 'q:' + o.id }]);
  rows.push([{ text: '✖️ Скасувати заявку', callback_data: 'c:' + o.id }]);
  await toAdmins(s, a => say(a, `🆕 <b>Нова заявка ${P.orderLine(o, 'uk')}</b>\nКабінет: ${esc(o.email || '—')}\nTelegram: ${whoLine(o)}\n${s.autoReq ? 'Реквізити надіслано автоматично. Чекаємо квитанцію.' : 'Натисніть, щоб надіслати реквізити.'}`, kb(rows)));
}
async function adminReceipt(s, o) {
  const cap = `🧾 <b>Квитанція · ${P.orderLine(o, 'uk')}</b>\nКабінет: <b>${esc(o.email || '—')}</b>${o.user_id ? '' : ' ⚠️ акаунт не знайдено'}\nTelegram: ${whoLine(o)}\n\nПеревірте надходження і підключіть. Відповідь на це повідомлення піде клієнту.`;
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
async function confirmed(s, o) {
  const u = await P.findUser(o.email, o.user_id);
  o = await P.updOrder(o.id, { status: 'review', user_id: u ? u.id : o.user_id, email: u ? u.email : o.email });
  await say(o.tg_chat, T(o.lang).thanks(o, s));
  await adminReceipt(s, o);
}

async function onMessage(s, m) {
  const chat = m.chat.id, text = (m.text || '').trim(), admin = isAdmin(s, chat);

  /* the admin links this chat: /admin CODE (the code is shown in the admin panel) */
  const am = /^\/admin(?:@\w+)?\s+(\S+)/i.exec(text);
  if (am) {
    if (am[1].toUpperCase() !== P.ADMIN_CODE()) return say(chat, 'Код не підходить. Скопіюйте його з адмінки → «Оплати · Telegram».');
    const list = [...new Set([...(s.admins || []).map(String), String(chat)])];
    await P.saveSettings({ admins: list });
    return say(chat, '✅ Готово! Цей чат підключено як адміністратора CODE. Сюди приходитимуть нові заявки й квитанції з кнопками «Підключити» / «Відхилити». Щоб відповісти клієнту — відповідайте (Reply) на повідомлення із заявкою.');
  }
  if (/^\/id\b/.test(text)) return say(chat, `Chat ID: <code>${chat}</code>`);

  /* admin replies to an order message → relayed to the client */
  if (admin && m.reply_to_message) {
    const src = (m.reply_to_message.text || m.reply_to_message.caption || ''), id = (/#([A-Z2-9]{6})\b/.exec(src) || [])[1];
    if (id) {
      const o = await P.getOrder(id);
      if (o && o.tg_chat) {
        if (m.photo) await tg('sendPhoto', { chat_id: o.tg_chat, photo: m.photo[m.photo.length - 1].file_id, caption: m.caption || '' });
        else if (m.document) await tg('sendDocument', { chat_id: o.tg_chat, document: m.document.file_id, caption: m.caption || '' });
        else if (text) await say(o.tg_chat, `💬 <b>CODE:</b> ${esc(text)}`);
        return say(chat, `↪️ Надіслано клієнту (#${o.id}).`);
      }
    }
  }

  /* a person opens the bot from the site: /start o_CODE */
  const st = /^\/start(?:@\w+)?(?:\s+(\S+))?/.exec(text);
  if (st) {
    const code = st[1] && /^o_([A-Za-z0-9]{6})$/.exec(st[1]);
    if (!code) return say(chat, T('uk').noOrder + '\n\n— — —\n\n' + T('en').noOrder);
    let o = await P.getOrder(code[1]);
    if (!o) return say(chat, T('uk').unknown);
    const t = T(o.lang);
    if (o.status === 'done') return say(chat, t.already(o));
    const first = !o.tg_chat || o.status === 'new';
    o = await P.updOrder(o.id, Object.assign({ tg_chat: chat, status: o.status === 'new' || o.status === 'cancelled' || o.status === 'rejected' ? 'started' : o.status }, who(m)));
    await say(chat, t.hello(o));
    if (s.autoReq) o = await sendReq(s, o); else await say(chat, t.reqWait);
    if (first) await adminNew(s, o);
    return;
  }

  const o = await P.openOrderForChat(chat);
  if (!o) { if (admin) return say(chat, 'Відкритих заявок у цьому чаті немає. Нові заявки клієнтів приходитимуть сюди.'); return say(chat, T('uk').noOrder + '\n\n— — —\n\n' + T('en').noOrder); }
  const t = T(o.lang);

  /* receipt */
  const photo = m.photo && m.photo[m.photo.length - 1], doc = m.document;
  if (photo || doc) {
    const was = o.status;
    let x = await P.updOrder(o.id, { receipt_file: photo ? photo.file_id : doc.file_id, receipt_type: photo ? 'photo' : 'document', status: was === 'review' ? 'review' : 'receipt' });
    if (was === 'review') { await say(chat, t.thanks(x, s)); return adminReceipt(s, x); }
    return say(chat, t.askEmail(x), kb([[{ text: t.yes, callback_data: 'ey:' + o.id }], [{ text: t.other, callback_data: 'en:' + o.id }]]));
  }

  /* email after «another email» */
  if (o.status === 'need_email' && text) {
    if (!EMAIL.test(text)) return say(chat, t.badEmail);
    const u = await P.findUser(text, null);
    if (!u) return say(chat, t.noAccount(text));
    const x = await P.updOrder(o.id, { email: u.email, user_id: u.id });
    if (!x.receipt_file) { await P.updOrder(o.id, { status: 'req_sent' }); return say(chat, t.needReceipt); }
    return confirmed(s, x);
  }

  /* anything else: an email typed straight away, or a question → to the admin */
  if (text && EMAIL.test(text) && (o.status === 'receipt')) {
    const u = await P.findUser(text, null); if (!u) return say(chat, t.noAccount(text));
    return confirmed(s, await P.updOrder(o.id, { email: u.email, user_id: u.id }));
  }
  if (text) {
    await toAdmins(s, a => say(a, `💬 <b>#${o.id}</b> · ${whoLine(o)}\n${esc(text)}\n\n<i>Відповідайте (Reply) на це повідомлення — відповідь піде клієнту.</i>`));
    return say(chat, o.status === 'req_sent' || o.status === 'started' ? t.relayed + '\n\n' + t.needReceipt : t.relayed);
  }
}

async function onCallback(s, q) {
  const chat = q.message && q.message.chat.id, [act, id] = String(q.data || '').split(':');
  const ack = text => tg('answerCallbackQuery', { callback_query_id: q.id, text: text || '' }).catch(() => {});
  const o = id && await P.getOrder(id);
  if (!o) return ack('Заявку не знайдено');
  const t = T(o.lang);

  /* client buttons */
  if (act === 'ey' || act === 'en') {
    if (String(o.tg_chat) !== String(chat)) return ack();
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await ack();
    if (o.status === 'done') return say(chat, t.already(o));
    if (act === 'en') { await P.updOrder(o.id, { status: 'need_email' }); return say(chat, t.typeEmail); }
    const u = await P.findUser(o.email, o.user_id);
    if (!u) { await P.updOrder(o.id, { status: 'need_email' }); return say(chat, t.noAccount(o.email || '—') + '\n\n' + t.typeEmail); }
    return confirmed(s, o);
  }

  /* admin buttons */
  if (!isAdmin(s, chat)) return ack('Лише для адміністратора');
  const by = 'Telegram' + (q.from && q.from.username ? ' @' + q.from.username : '');
  const close = async line => {
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await say(chat, line, { reply_to_message_id: q.message.message_id });
  };
  if (act === 'q') { if (!o.tg_chat) return ack('Клієнт ще не відкрив бота'); await sendReq(s, o); await ack('Реквізити надіслано'); return close(`💳 Реквізити надіслано клієнту (#${o.id}).`); }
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
      return say(chat, e.code === 'no_user' ? `⚠️ #${o.id}: кабінет з email ${esc(o.email || '—')} не знайдено. Попросіть клієнта надіслати правильний email або підключіть вручну в адмінці.` : `⚠️ Не вдалося підключити #${o.id}: ${esc(e.message)}`);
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
