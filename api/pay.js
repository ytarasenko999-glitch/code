/* CODE · payment orders for the site and the admin panel (manual payments through the Telegram bot, see api/_pay.js).
   Site:  POST { mode:'order', plan, period, lang } with the user's token → { id, link, bot, hours }
   Admin: POST { mode: 'status' | 'setup' | 'save' | 'activate' | 'reject' | 'notify' | 'file' | 'send' | 'unlink' } with an admin token. */
const P = require('./_pay.js');
const json = (res, code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(obj)); };
const H = t => ({ apikey: P.SB_KEY, Authorization: `Bearer ${t}`, 'content-type': 'application/json' });
async function user(t) { const r = await fetch(`${P.SB_URL}/auth/v1/user`, { headers: { apikey: P.SB_KEY, Authorization: `Bearer ${t}` } }); return r.ok ? r.json() : null; }
async function isAdmin(t) { const r = await fetch(`${P.SB_URL}/rest/v1/rpc/is_admin`, { method: 'POST', headers: H(t), body: '{}' }); return r.ok && (await r.json()) === true; }

const WH = P.ORIGIN + '/api/pay?tg=1';
module.exports = async (req, res) => {
  /* Telegram webhook lives here too (one serverless function for all payment traffic) */
  if (req.query && req.query.tg) return require('./_tg.js')(req, res);
  try {
    if (req.method !== 'POST') return json(res, 405, { code: 'method' });
    let b = req.body || {}; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { b = {}; } }
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { code: 'login' });
    const u = await user(token); if (!u) return json(res, 401, { code: 'login' });

    /* ---- site: create (or reuse) an order and give the bot link ---- */
    if (b.mode === 'order') {
      if (!P.SERVICE || !P.TOKEN) return json(res, 503, { code: 'not_ready' });
      const s = await P.settings(); if (!s.bot) return json(res, 503, { code: 'not_ready' });
      const plan = ['plus', 'pro', 'pack'].includes(b.plan) ? b.plan : null; if (!plan) return json(res, 400, { code: 'bad_plan' });
      const o = await P.createOrder({ uid: u.id, email: u.email, plan, period: b.period, lang: b.lang });
      if (!o) return json(res, 500, { code: 'error' });
      return json(res, 200, { id: o.id, bot: s.bot, link: `https://t.me/${s.bot}?start=o_${o.id}`, hours: s.hours || 12, amount: o.amount });
    }

    /* site cabinet: a personal link that connects this account to the bot (subscription status, plans, renewals) */
    if (b.mode === 'link') {
      if (!P.TOKEN) return json(res, 503, { code: 'not_ready' });
      const s = await P.settings(); if (!s.bot) return json(res, 503, { code: 'not_ready' });
      return json(res, 200, { link: `https://t.me/${s.bot}?start=${P.linkParam(u.id)}`, bot: s.bot });
    }

    if (!(await isAdmin(token))) return json(res, 403, { code: 'admin_only' });
    const by = u.email;

    if (b.mode === 'status') {
      const s = await P.settings(); let me = null, wh = null, table = true;
      if (P.TOKEN) { try { me = await P.tg('getMe'); } catch (e) { me = { error: e.message }; } try { wh = await P.tg('getWebhookInfo'); } catch (_) {} }
      try { await P.sb('pay_orders?select=id&limit=1'); } catch (e) { table = e.code !== 'no_table'; }
      try { await P.sb('tg_links?select=chat&limit=1'); } catch (e) { table = false; }
      return json(res, 200, { token: !!P.TOKEN, service: !!P.SERVICE, resend: !!process.env.RESEND_API_KEY, table, me, webhook: wh ? { url: wh.url, ok: wh.url === WH, pending: wh.pending_update_count, error: wh.last_error_message || null } : null, adminCode: P.TOKEN ? P.ADMIN_CODE() : '', settings: { payLink: s.payLink, requisites: s.requisites, hours: s.hours, autoReq: s.autoReq !== false, admins: (s.admins || []).length, bot: s.bot } });
    }
    if (b.mode === 'setup') {
      const me = await P.tg('getMe');
      await P.tg('setWebhook', { url: WH, secret_token: P.WH_SECRET(), allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
      await P.profile();
      await P.saveSettings({ bot: me.username });
      return json(res, 200, { ok: true, bot: me.username });
    }
    if (b.mode === 'save') {
      const patch = {};
      if (typeof b.requisites === 'string') patch.requisites = b.requisites.slice(0, 2000);
      if (typeof b.payLink === 'string') { const l = b.payLink.trim(); if (l && !/^https:\/\/[^\s]+$/.test(l)) return json(res, 400, { code: 'bad_link' }); patch.payLink = l.replace(/[?&]a=[\d.]+/, '').replace(/\?$/, ''); }
      if (b.hours != null) patch.hours = Math.min(72, Math.max(1, parseInt(b.hours, 10) || 12));
      if (b.autoReq != null) patch.autoReq = !!b.autoReq;
      const v = await P.saveSettings(patch); return json(res, 200, { ok: true, settings: v });
    }
    if (b.mode === 'unlink') { await P.saveSettings({ admins: [] }); return json(res, 200, { ok: true }); }

    const o = b.id ? await P.getOrder(b.id) : null;
    if (b.mode === 'activate') {
      if (!o) return json(res, 404, { code: 'not_found' });
      if (b.email && b.email !== o.email) await P.updOrder(o.id, { email: String(b.email).trim(), user_id: null });
      const r = await P.activate(b.email ? await P.getOrder(o.id) : o, by);
      if (P.TOKEN) { const s = await P.settings(); for (const a of (s.admins || [])) await P.say(a, `✅ #${o.id} підключено з адмінки (${P.esc(by)}): ${P.esc(r.order.email)}${r.sub && r.sub.paid_until ? ' до ' + P.fmtDate(r.sub.paid_until, 'uk') : ''}.`).catch(() => {}); }
      return json(res, 200, { ok: true, already: !!r.already, order: r.order, notified: r.notified || null });
    }
    if (b.mode === 'reject') {
      if (!o) return json(res, 404, { code: 'not_found' });
      await P.updOrder(o.id, { status: b.cancel ? 'cancelled' : 'rejected', note: b.note || o.note || null });
      if (!b.cancel && o.tg_chat) await P.say(o.tg_chat, P.T(o.lang).rejected(o) + (b.note ? '\n\n' + P.esc(b.note) : '')).catch(() => {});
      return json(res, 200, { ok: true });
    }
    /* the admin sets the amount (plan change) and the bot sends the payment link */
    if (b.mode === 'amount') {
      if (!o || !o.tg_chat) return json(res, 400, { code: 'no_chat' });
      const amount = parseInt(b.amount, 10); if (!(amount > 0 && amount < 1e6)) return json(res, 400, { code: 'bad_amount' });
      const s = await P.settings(), x = await P.updOrder(o.id, { amount, status: o.status === 'started' || o.status === 'new' ? 'req_sent' : o.status }), url = P.payUrl(x, s), t = P.T(x.lang);
      await P.say(x.tg_chat, t.req(x, s), url ? { reply_markup: { inline_keyboard: [[{ text: t.pay(x), url }]] } } : undefined);
      return json(res, 200, { ok: true, order: x });
    }
    if (b.mode === 'send') {
      if (!o || !o.tg_chat) return json(res, 400, { code: 'no_chat' });
      const t = String(b.text || '').trim().slice(0, 3000); if (!t) return json(res, 400, { code: 'empty' });
      await P.say(o.tg_chat, `💬 <b>CODE:</b> ${P.esc(t)}`); return json(res, 200, { ok: true });
    }
    if (b.mode === 'file') {
      if (!o || !o.receipt_file) return json(res, 404, { code: 'no_file' });
      const f = await P.tg('getFile', { file_id: o.receipt_file });
      const r = await fetch(`https://api.telegram.org/file/bot${P.TOKEN}/${f.file_path}`);
      if (!r.ok) return json(res, 502, { code: 'tg_file' });
      const buf = Buffer.from(await r.arrayBuffer()), ext = (f.file_path.split('.').pop() || '').toLowerCase();
      res.statusCode = 200; res.setHeader('cache-control', 'no-store');
      res.setHeader('content-type', ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : /jpe?g/.test(ext) ? 'image/jpeg' : 'application/octet-stream');
      return res.end(buf);
    }
    /* the admin changed a subscription in the CRM (user card): notify the person + close their open orders */
    if (b.mode === 'notify') {
      const plan = ['plus', 'pro', 'pack'].includes(b.plan) ? b.plan : null; if (!plan) return json(res, 400, { code: 'bad_plan' });
      let ord = null;
      if (b.user_id || b.email) {
        try {
          const q = b.user_id ? `user_id=eq.${b.user_id}` : `email=ilike.${encodeURIComponent(String(b.email).replace(/[%_]/g, '\\$&'))}`;
          const open = await P.sb(`pay_orders?select=*&${q}&status=in.(${P.OPEN.filter(x => x !== 'new').join(',')})&order=updated_at.desc`);
          for (const x of open) { const d = await P.updOrder(x.id, { status: 'done', paid_until: b.paid_until || null, note: 'підключено в адмінці: ' + by }); if (!ord) ord = d; }
        } catch (_) {}
      }
      const n = await P.notify({ user_id: b.user_id || null, email: b.email, name: b.name || '', plan, period: b.period === 'y' ? 'y' : 'm', paid_until: b.paid_until, amount: b.amount || (P.PRICE[plan] || {})[b.period === 'y' ? 'y' : 'm'] || '', order: ord });
      return json(res, 200, { ok: true, notified: n, closed: ord ? ord.id : null });
    }
    return json(res, 400, { code: 'bad_mode' });
  } catch (e) {
    return json(res, e.code === 'no_table' ? 503 : e.code === 'no_user' ? 400 : 500, { code: e.code || 'error', detail: String(e.message || e).slice(0, 300) });
  }
};
