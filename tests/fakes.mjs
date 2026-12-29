// Stand-ins for Paystack and Cloudinary, used by the tests.
import http from 'node:http';
export function fakes(port, key) {
  const tx = {}, photos = {}, calls = [];
  const srv = http.createServer(async (q, r) => {
    const chunks = []; for await (const c of q) chunks.push(c); const raw = Buffer.concat(chunks), u = new URL(q.url, 'http://x');
    const out = (b, s = 200) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
    if (u.pathname.startsWith('/v1_1/')) { const id = raw.toString('latin1').match(/name="public_id"\r\n\r\n(.*)\r\n/)[1]; calls.push(u.pathname.split('/').pop()); if (u.pathname.endsWith('destroy')) delete photos[id]; else photos[id] = raw; return out({ public_id: id }); }
    if (u.pathname.startsWith('/view/')) { const id = u.pathname.slice(6); if (!photos[id]) return out({}, 404); r.writeHead(200, { 'content-type': 'image/jpeg' }); return r.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }
    if (q.headers.authorization !== 'Bearer ' + key) return out({ status: false, message: 'Invalid key' }, 401);
    const b = raw.length ? JSON.parse(raw) : {}; calls.push(u.pathname);
    if (u.pathname === '/transaction/initialize') { if (fakes.refuse) return out({ status: false, message: fakes.refuse }, 400);
      tx[b.reference] = { reference: b.reference, amount: +b.amount, currency: b.currency, status: 'abandoned', domain: key.startsWith('sk_test') ? 'test' : 'live', channel: 'mobile_money', authorization: { bank: 'MTN' }, email: b.email };
      return out({ status: true, data: { authorization_url: 'https://checkout.paystack.com/' + b.reference, access_code: b.reference, reference: b.reference } }); }
    const t = tx[u.pathname.split('/').pop()]; return t ? out({ status: true, data: t }) : out({ status: false, message: 'Transaction reference not found' }, 404);
  }).listen(port);
  return { tx, photos, calls, close: () => srv.close() };
}
