import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bangladeshMobile, createShurjopaySandbox, isSandboxCheckoutUrl, judgeVerification, sandboxApi, sandboxCredentials, SandboxGatewayError,
} from './shurjopay-sandbox.ts';

// F09: the sandbox client with a fake fetch. No network access and no real credentials.

const credentials = { username: 'test-user', password: 'test-pass', prefix: 'sp' };
const checkoutUrl = 'https://sandbox.securepay.shurjopayment.com/spaycheckout/?token=abc&order_id=sp123';
type Call = { url: string; init: RequestInit };

function fakeFetch(answers: unknown[], calls: Call[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}
const token = { token: 'tok-1', store_id: 1, token_type: 'Bearer', expires_in: 3600 };
const request = {
  customerOrderId: 'SCABCDEFGH12345678', amountPoisha: 40500, returnUrl: 'http://127.0.0.1:5173/orders/payment-return',
  cancelUrl: 'http://127.0.0.1:5173/orders/payment-return', clientIp: '127.0.0.1',
  customer: { name: 'Test A', email: 'a@example.test', phone: '01712345678', address: 'Road 5, Mohakhali', city: 'Mohakhali' },
};

test('test payments start only with all three sandbox settings', () => {
  assert.equal(sandboxCredentials({}), null);
  assert.equal(sandboxCredentials({ SHURJOPAY_SANDBOX_USERNAME: 'u', SHURJOPAY_SANDBOX_PASSWORD: 'p' }), null);
  assert.deepEqual(sandboxCredentials({ SHURJOPAY_SANDBOX_USERNAME: ' u ', SHURJOPAY_SANDBOX_PASSWORD: 'p', SHURJOPAY_SANDBOX_PREFIX: 'sp' }),
    { username: 'u', password: 'p', prefix: 'sp' });
});

test('starting a payment gets a token, then sends the order to the sandbox secret-pay endpoint', async () => {
  const calls: Call[] = [];
  const client = createShurjopaySandbox(credentials, fakeFetch([token, { checkout_url: checkoutUrl, sp_order_id: 'sp123', customer_order_id: request.customerOrderId, amount: 405, currency: 'BDT' }], calls));
  assert.deepEqual(await client.initiate(request), { checkoutUrl, spOrderId: 'sp123' });
  assert.deepEqual(calls.map(call => call.url), [sandboxApi + '/get_token', sandboxApi + '/secret-pay']);
  assert.ok(calls.every(call => call.init.redirect === 'error' && call.init.method === 'POST'));
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { username: 'test-user', password: 'test-pass' });
  assert.equal((calls[1].init.headers as Record<string, string>).Authorization, 'Bearer tok-1');
  const body = JSON.parse(String(calls[1].init.body));
  assert.equal(body.amount, 405);
  assert.equal(body.currency, 'BDT');
  assert.equal(body.order_id, request.customerOrderId);
  assert.equal(body.prefix, 'sp');
  assert.equal(body.store_id, '1');
  assert.equal(body.customer_phone, '01712345678');
  assert.equal(body.customer_city, 'Mohakhali');
});

test('a checkout link outside the shurjoPay sandbox is refused', async () => {
  for (const url of ['https://engine.shurjopayment.com/pay?x=1', 'https://sandbox.shurjopayment.com.evil.test/x', 'http://sandbox.shurjopayment.com/x']) {
    const client = createShurjopaySandbox(credentials, fakeFetch([token, { checkout_url: url, sp_order_id: 'sp123' }]));
    await assert.rejects(client.initiate(request), (error: unknown) => error instanceof SandboxGatewayError && error.status === 502, url);
  }
  assert.equal(isSandboxCheckoutUrl(checkoutUrl), true);
  assert.equal(isSandboxCheckoutUrl('https://sandbox.shurjopayment.com/spaycheckout'), true);
  assert.equal(isSandboxCheckoutUrl('https://user:pw@sandbox.shurjopayment.com/x'), false);
  assert.equal(isSandboxCheckoutUrl('javascript:alert(1)'), false);
});

test('network failures and rejected credentials become readable errors without secrets', async () => {
  const down = createShurjopaySandbox(credentials, fakeFetch([new TypeError('fetch failed')]));
  await assert.rejects(down.initiate(request), (error: unknown) => error instanceof SandboxGatewayError && error.status === 503 && !error.message.includes('test-pass'));
  const refused = createShurjopaySandbox(credentials, fakeFetch([{ message: 'Unauthorized', sp_code: '1064' }]));
  await assert.rejects(refused.verify('sp123'), /did not accept this server’s test credentials/);
});

test('verification accepts exactly one record of the array the sandbox returns', async () => {
  const calls: Call[] = [];
  const record = { sp_code: '1000', order_id: 'sp123', customer_order_id: request.customerOrderId, amount: '405.0000', currency: 'BDT', bank_trx_id: 'BTX1' };
  const client = createShurjopaySandbox(credentials, fakeFetch([token, [record]], calls));
  assert.deepEqual(JSON.parse(JSON.stringify(await client.verify('sp123'))), record);
  assert.equal(calls[1].url, sandboxApi + '/verification');
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { order_id: 'sp123' });
  const empty = createShurjopaySandbox(credentials, fakeFetch([token, []]));
  assert.equal(await empty.verify('sp123'), null);
  const ambiguous = createShurjopaySandbox(credentials, fakeFetch([token, [record, record]]));
  assert.equal(await ambiguous.verify('sp123'), null);
});

test('only code 1000 with the exact amount, BDT and this attempt’s ids counts as a test payment', () => {
  const expected = { amountPoisha: 40500, customerOrderId: 'SC1', spOrderId: 'sp123' };
  const ok = { sp_code: '1000', order_id: 'sp123', customer_order_id: 'SC1', amount: '405.0000', currency: 'BDT', bank_trx_id: 'BTX1' };
  assert.deepEqual(judgeVerification(ok, expected), { result: 'paid', spCode: '1000', bankTrxId: 'BTX1' });
  assert.equal(judgeVerification({ ...ok, sp_code: 1000 }, expected).result, 'paid');
  assert.equal(judgeVerification({ ...ok, amount: '400.00' }, expected).result, 'unverified');
  assert.equal(judgeVerification({ ...ok, currency: 'USD' }, expected).result, 'unverified');
  assert.equal(judgeVerification({ ...ok, customer_order_id: 'SC2' }, expected).result, 'unverified');
  assert.equal(judgeVerification({ ...ok, order_id: 'sp999' }, expected).result, 'unverified');
  assert.equal(judgeVerification({ ...ok, amount: 'abc' }, expected).result, 'unverified');
  for (const raw of [{ ...ok, order_id: undefined }, { ...ok, amount: '405.001' }, { ...ok, bank_trx_id: '0' },
    { ...ok, transaction_status: 'Cancelled' }, { ...ok, recived_amount: '0.0000' }, { ...ok, sp_code: '1001', customer_order_id: 'wrong' }])
    assert.equal(judgeVerification(raw, expected).result, 'unverified');
  assert.equal(judgeVerification({ ...ok, sp_code: '1001' }, expected).result, 'failed');
  assert.equal(judgeVerification({ ...ok, sp_code: '1002', bank_trx_id: '0' }, expected).bankTrxId, undefined);
  assert.equal(judgeVerification({ ...ok, sp_code: '1002' }, expected).result, 'cancelled');
  assert.equal(judgeVerification({ ...ok, sp_code: '1068' }, expected).result, 'unverified');
  assert.equal(judgeVerification(null, expected).result, 'unverified');
});

test('phone numbers must be Bangladeshi mobiles and are normalized', () => {
  assert.equal(bangladeshMobile.parse('01712345678'), '01712345678');
  assert.equal(bangladeshMobile.parse('+8801712-345 678'), '01712345678');
  assert.equal(bangladeshMobile.parse('8801912345678'), '01912345678');
  for (const bad of ['0171234567', '01212345678', '+441712345678', '017123456789', 'call me']) assert.equal(bangladeshMobile.safeParse(bad).success, false, bad);
});
