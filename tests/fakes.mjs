// Stand-ins for Paystack and Cloudinary, used by the tests.
import http from 'node:http';
export function fakes(port, key) {
  const tx = {}, tr = {}, photos = {}, calls = [];
  const srv = http.createServer(async (q, r) => {
    const chunks = []; for await (const c of q) chunks.push(c); const raw = Buffer.concat(chunks), u = new URL(q.url, 'http://x');
    const out = (b, s = 200) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
    if (u.pathname.startsWith('/v1_1/')) { const id = raw.toString('latin1').match(/name="public_id"\r\n\r\n(.*)\r\n/)[1]; calls.push(u.pathname.split('/').pop()); if (u.pathname.endsWith('destroy')) delete photos[id]; else photos[id] = raw; return out({ public_id: id }); }
    if (u.pathname.startsWith('/view/')) { const id = u.pathname.slice(6); if (!photos[id]) return out({}, 404); r.writeHead(200, { 'content-type': 'image/jpeg' }); return r.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }
    const used = (q.headers.authorization || '').slice(7); if (![key].flat().includes(used)) return out({ status: false, message: 'Invalid key' }, 401);
    const b = raw.length ? JSON.parse(raw) : {}; calls.push(u.pathname);
    if (u.pathname === '/transaction/initialize') { if (fakes.refuse) return out({ status: false, message: fakes.refuse }, 400);
      tx[b.reference] = { reference: b.reference, amount: +b.amount, currency: b.currency, status: 'abandoned', domain: used.startsWith('sk_test') ? 'test' : 'live', channel: 'mobile_money', authorization: { bank: 'MTN' }, email: b.email };
      return out({ status: true, data: { authorization_url: 'https://checkout.paystack.com/' + b.reference, access_code: b.reference, reference: b.reference } }); }
    if (u.pathname === '/bank/resolve') return u.searchParams.get('account_number') === '0241234567' ? out({ status: true, data: { account_name: 'KOFI ASANTE' } }) : out({ status: false, message: 'Could not resolve account name' }, 422);
    if (u.pathname === '/transferrecipient') return b.account_number === '0240000000' ? out({ status: false, message: 'Invalid number' }, 400) : out({ status: true, data: { recipient_code: 'RCP_' + b.bank_code + b.account_number } });
    if (u.pathname === '/transfer/disable_otp' && raw.length) { r.writeHead(400); return r.end(); } // strict: this one takes no body
    if (fakes.noCodes && /^\/transfer\/(resend_otp|finalize_transfer)$/.test(u.pathname)) { r.writeHead(403); return r.end(); }
    if (u.pathname === '/transfer/resend_otp') return out({ status: true, message: 'OTP has been resent' });
    if (u.pathname === '/transfer/finalize_transfer') { const t = Object.values(tr).find(t => t.transfer_code === b.transfer_code); if (!t || b.otp !== '928783') return out({ status: false, message: 'Invalid OTP' }, 400); t.status = 'success'; return out({ status: true, data: t }); }
    if (u.pathname === '/transfer/disable_otp') return out({ status: true, message: 'OTP has been sent' });
    if (u.pathname === '/transfer/disable_otp_finalize') { if (b.otp !== '928783') return out({ status: false, message: 'Invalid OTP' }, 400); fakes.otpOff = used; return out({ status: true, message: 'OTP requirement for transfers has been disabled' }); }
    if (u.pathname === '/transfer/enable_otp') { fakes.otpOff = ''; return out({ status: true, message: 'OTP enabled' }); }
    if (u.pathname === '/transfer') { if (fakes.noTransfer) return out({ status: false, message: 'Your balance is not enough to fulfil this request' }, 400);
      tr[b.reference] = { transfer_code: 'TRF_' + b.reference, reference: b.reference, amount: b.amount, status: fakes.transfer || 'success', recipient: b.recipient }; if (fakes.lost) return out({ status: false, message: 'Gateway timeout' }, 504); return out({ status: true, data: tr[b.reference] }); }
    if (u.pathname.startsWith('/transfer/verify/')) { const t = tr[u.pathname.split('/').pop()]; return t ? out({ status: true, data: t }) : out({ status: false, message: 'Transfer not found' }, 404); }
    const t = tx[u.pathname.split('/').pop()]; return t ? out({ status: true, data: t }) : out({ status: false, message: 'Transaction reference not found' }, 404);
  }).listen(port);
  return { tx, tr, photos, calls, close: () => srv.close() };
}
