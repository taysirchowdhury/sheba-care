import { z } from 'zod';

// F09: shurjoPay **Sandbox** client. The base URL is fixed to shurjoPay's test system, so this code cannot take
// real payments. Credentials come only from the server environment and are never logged or sent to the browser.
// Docs: https://shurjopay.com.bd/frontend-developers/direct-integration-with-api (sandbox API, last updated April 2023).

export const sandboxApi = 'https://sandbox.shurjopayment.com/api';

export class SandboxGatewayError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface SandboxCredentials { username: string; password: string; prefix: string }

/** Reads SHURJOPAY_SANDBOX_* from the environment; null when test payments are not set up on this server. */
export function sandboxCredentials(env: NodeJS.ProcessEnv = process.env): SandboxCredentials | null {
  const username = env.SHURJOPAY_SANDBOX_USERNAME?.trim();
  const password = env.SHURJOPAY_SANDBOX_PASSWORD?.trim();
  const prefix = env.SHURJOPAY_SANDBOX_PREFIX?.trim();
  return username && password && prefix ? { username, password, prefix } : null;
}

/** Checkout pages live on sandbox subdomains of shurjopayment.com (e.g. sandbox.securepay.shurjopayment.com). */
export function isSandboxCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (host === 'shurjopayment.com' || host.endsWith('.shurjopayment.com')) && host.split('.').includes('sandbox');
  } catch {
    return false;
  }
}

/** A Bangladeshi mobile number, stored nowhere: normalized to 01XXXXXXXXX and sent only to the sandbox. */
export const bangladeshMobile = z.string().trim().transform(value => value.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^(?:\+?88)?01[3-9]\d{8}$/)).transform(value => value.slice(-11));

export interface InitiateRequest {
  customerOrderId: string;
  amountPoisha: number;
  customer: { name: string; email: string; phone: string; address: string; city: string };
  returnUrl: string;
  cancelUrl: string;
  clientIp?: string;
}
export interface InitiateResult { checkoutUrl: string; spOrderId: string }
/** One verification record as shurjoPay returns it; fields are loosely typed because the docs are inconsistent. */
export interface RawVerification {
  sp_code?: string | number; order_id?: string; customer_order_id?: string; amount?: string | number;
  currency?: string; bank_trx_id?: string; transaction_status?: string; bank_status?: string; received_amount?: string | number; recived_amount?: string | number;
}
export interface SandboxGateway {
  initiate(request: InitiateRequest): Promise<InitiateResult>;
  verify(spOrderId: string): Promise<RawVerification | null>;
}

export const spOrderId = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/);
const tokenResponse = z.object({ token: z.string().min(1).max(4096), store_id: z.union([z.number(), z.string().min(1).max(40)]), token_type: z.string().max(20).optional() });
const moneyField = z.union([z.string().max(40), z.number()]);
const initiateResponse = z.object({ checkout_url: z.string().max(2048), sp_order_id: spOrderId, customer_order_id: z.string(), amount: moneyField, currency: z.string() });
const looseText = z.union([z.string().max(200), z.number()]).optional();
const verificationRecord = z.object({
  sp_code: looseText, order_id: z.string().max(100).optional(), customer_order_id: z.string().max(100).optional(),
  amount: looseText, currency: z.string().max(10).optional(), bank_trx_id: z.string().max(100).nullable().optional().transform(v => v ?? undefined),
  transaction_status: z.string().max(60).nullable().optional().transform(v => v ?? undefined),
  bank_status: z.string().max(60).nullable().optional().transform(v => v ?? undefined),
  received_amount: looseText, recived_amount: looseText,
});

const unavailable = () => new SandboxGatewayError(503, 'The shurjoPay Sandbox is not responding. Try the test payment again shortly.');

export function createShurjopaySandbox(credentials: SandboxCredentials, fetchImpl: typeof fetch = fetch): SandboxGateway {
  async function post(path: string, body: object, auth?: { token: string; type: string }) {
    let response: Response;
    try {
      response = await fetchImpl(sandboxApi + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(auth && { Authorization: `${auth.type} ${auth.token}` }) },
        body: JSON.stringify(body),
      });
    } catch {
      throw unavailable();
    }
    if (!response.ok) throw unavailable();
    return response.json().catch(() => { throw unavailable(); });
  }

  // A fresh token for each call: it lives about 15 minutes and these calls are rare.
  async function token() {
    const parsed = tokenResponse.safeParse(await post('/get_token', { username: credentials.username, password: credentials.password }));
    if (!parsed.success) throw new SandboxGatewayError(503, 'Sandbox test payments are not available: the sandbox did not accept this server’s test credentials.');
    return { token: parsed.data.token, type: 'Bearer', storeId: String(parsed.data.store_id) };
  }

  return {
    async initiate(request) {
      const auth = await token();
      const parsed = initiateResponse.safeParse(await post('/secret-pay', {
        prefix: credentials.prefix, token: auth.token, store_id: auth.storeId,
        return_url: request.returnUrl, cancel_url: request.cancelUrl,
        amount: Number((request.amountPoisha / 100).toFixed(2)), currency: 'BDT', order_id: request.customerOrderId,
        customer_name: request.customer.name, customer_email: request.customer.email, customer_phone: request.customer.phone,
        customer_address: request.customer.address, customer_city: request.customer.city,
        ...(request.clientIp && { client_ip: request.clientIp }),
      }, auth));
      if (!parsed.success || !isSandboxCheckoutUrl(parsed.data.checkout_url) || parsed.data.customer_order_id !== request.customerOrderId ||
          exactPoisha(parsed.data.amount) !== request.amountPoisha || parsed.data.currency.toUpperCase() !== 'BDT' ||
          new URL(parsed.data.checkout_url).searchParams.get('order_id') !== parsed.data.sp_order_id) {
        throw new SandboxGatewayError(502, 'The shurjoPay Sandbox returned an unexpected answer. No payment was started.');
      }
      return { checkoutUrl: parsed.data.checkout_url, spOrderId: parsed.data.sp_order_id };
    },
    async verify(id) {
      const auth = await token();
      const body = await post('/verification', { order_id: id }, auth);
      if (Array.isArray(body) && body.length !== 1) return null;
      const first = Array.isArray(body) ? body[0] : body;
      const parsed = verificationRecord.safeParse(first);
      return parsed.success ? parsed.data : null;
    },
  };
}

/** Provider sometimes returns four decimal places (e.g. 10.0000). Reject fractional poisha, exponent notation and malformed amounts. */
function exactPoisha(amount: unknown): number | null {
  if (typeof amount !== 'string' && typeof amount !== 'number') return null;
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(amount));
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(value) ? value : null;
}

export type SandboxResult = 'paid' | 'failed' | 'cancelled' | 'unverified';

/**
 * Decides what a verification means. Only sp_code 1000 with the exact amount in BDT, for this attempt's own
 * order ids, counts as a (test) payment. Declined (1001) and cancelled (1002) are final; anything else stays
 * unverified and can be checked again.
 */
export function judgeVerification(raw: RawVerification | null, expected: { amountPoisha: number; customerOrderId: string; spOrderId: string }):
  { result: SandboxResult; spCode?: string; bankTrxId?: string } {
  if (!raw) return { result: 'unverified' };
  const spCode = raw.sp_code === undefined ? undefined : String(raw.sp_code).trim();
  const bankTrxId = raw.bank_trx_id && raw.bank_trx_id !== '0' ? raw.bank_trx_id : undefined;
  const base = { ...(spCode && { spCode }), ...(bankTrxId && { bankTrxId }) };
  const matches = exactPoisha(raw.amount) === expected.amountPoisha &&
    raw.currency?.toUpperCase() === 'BDT' && raw.customer_order_id === expected.customerOrderId && raw.order_id === expected.spOrderId;
  if (!matches) return { result: 'unverified', ...(spCode && { spCode }) };
  if (spCode === '1001') return { result: 'failed', ...base };
  if (spCode === '1002') return { result: 'cancelled', ...base };
  // A purported success with an explicitly cancelled/failed/pending transaction or no bank reference is not proof.
  const contradictory = /cancel|fail|declin|pending|initiat|unpaid/i.test([raw.transaction_status, raw.bank_status].filter(Boolean).join(' '));
  const received = raw.received_amount ?? raw.recived_amount;
  const receivedValid = received === undefined || (exactPoisha(received) ?? 0) > 0;
  return { result: spCode === '1000' && bankTrxId && !contradictory && receivedValid ? 'paid' : 'unverified', ...base };
}
