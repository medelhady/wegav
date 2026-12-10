const GRAPH = 'https://graph.facebook.com/v21.0';
const WINDOW_MS = 24 * 60 * 60 * 1000;

const sbUrl = () => (process.env.SUPABASE_URL || '').trim();
const sbKey = () => (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const sbh = () => ({ Authorization: `Bearer ${sbKey()}`, apikey: sbKey(), 'Content-Type': 'application/json' });

function windowOpen(msgs) {
  const lastIn = [...msgs].reverse().find(m => m.direction === 'in');
  return Boolean(lastIn) && Date.now() - new Date(lastIn.created_at).getTime() < WINDOW_MS;
}

export default async function handler(req, res) {
  if (!process.env.ADMIN_PASSWORD || req.headers['x-admin-password'] !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // قائمة المحادثات (الأحدث أولاً) أو محادثة واحدة
  if (req.method === 'GET') {
    const phone = req.query.phone;

    if (!phone) {
      const r = await fetch(
        `${sbUrl()}/rest/v1/admin_chats?select=phone,direction,body,media_kind,read_by_admin,created_at&order=created_at.desc&limit=2000`,
        { headers: sbh() }
      );
      const rows = await r.json();
      const map = new Map();
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!map.has(row.phone)) map.set(row.phone, { phone: row.phone, last: row, unread: 0 });
        if (row.direction === 'in' && !row.read_by_admin) map.get(row.phone).unread++;
      }
      return res.json([...map.values()]);
    }

    const r = await fetch(
      `${sbUrl()}/rest/v1/admin_chats?phone=eq.${encodeURIComponent(phone)}&select=*&order=created_at.asc`,
      { headers: sbh() }
    );
    const msgs = await r.json();
    const list = Array.isArray(msgs) ? msgs : [];

    // تحديد الرسائل كمقروءة عند فتح المحادثة
    await fetch(
      `${sbUrl()}/rest/v1/admin_chats?phone=eq.${encodeURIComponent(phone)}&direction=eq.in&read_by_admin=eq.false`,
      { method: 'PATCH', headers: { ...sbh(), Prefer: 'return=minimal' }, body: JSON.stringify({ read_by_admin: true }) }
    );
    return res.json({ messages: list, windowOpen: windowOpen(list) });
  }

  // إرسال رد نصي من رقم البوت
  if (req.method === 'POST') {
    const { phone, text } = req.body || {};
    const body = String(text || '').trim();
    if (!phone || !body) return res.status(400).json({ error: 'phone and text required' });

    const r = await fetch(
      `${sbUrl()}/rest/v1/admin_chats?phone=eq.${encodeURIComponent(phone)}&select=*&order=created_at.asc`,
      { headers: sbh() }
    );
    const msgs = await r.json();
    if (!windowOpen(Array.isArray(msgs) ? msgs : [])) {
      return res.status(409).json({ error: 'window closed' });
    }

    const token = (process.env.BOT_WA_TOKEN || process.env.WHATSAPP_TOKEN || '').trim();
    const pid = (process.env.BOT_PHONE_NUMBER_ID || '').trim();
    const sent = await fetch(`${GRAPH}/${pid}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body } }),
    });
    if (!sent.ok) {
      return res.status(502).json({ error: 'whatsapp send failed', detail: (await sent.text()).slice(0, 200) });
    }

    await fetch(`${sbUrl()}/rest/v1/admin_chats`, {
      method: 'POST',
      headers: { ...sbh(), Prefer: 'return=minimal' },
      body: JSON.stringify({ phone, direction: 'out', body, read_by_admin: true }),
    });
    return res.json({ ok: true });
  }

  return res.status(405).end();
}
