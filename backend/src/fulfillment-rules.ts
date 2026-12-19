import { z } from 'zod';

// F10: rules for confirming, preparing, handing over, rejecting, cancelling and releasing pickup orders.
// No database code, so the lifecycle can be unit tested.

export const orderStatuses = ['pending', 'confirmed', 'preparing', 'ready', 'collected', 'rejected', 'cancelled', 'not-collected'] as const;
export type OrderStatus = typeof orderStatuses[number];
/** Orders that still hold reserved stock. */
export const activeStatuses: readonly OrderStatus[] = ['pending', 'confirmed', 'preparing', 'ready'];
export const isActive = (status: OrderStatus) => activeStatuses.includes(status);

export type OrderActor = 'pharmacy' | 'patient';
export const transitions = ['confirm', 'prepare', 'ready', 'reject', 'cancel', 'not-collected', 'handover'] as const;
export type Transition = typeof transitions[number];

const rules: Record<Transition, { to: OrderStatus; from: readonly OrderStatus[]; actor: OrderActor }> = {
  confirm: { to: 'confirmed', from: ['pending'], actor: 'pharmacy' },
  prepare: { to: 'preparing', from: ['confirmed'], actor: 'pharmacy' },
  ready: { to: 'ready', from: ['confirmed', 'preparing'], actor: 'pharmacy' },
  reject: { to: 'rejected', from: activeStatuses, actor: 'pharmacy' },
  cancel: { to: 'cancelled', from: ['pending', 'confirmed', 'preparing'], actor: 'patient' },
  'not-collected': { to: 'not-collected', from: activeStatuses, actor: 'pharmacy' },
  handover: { to: 'collected', from: ['ready'], actor: 'pharmacy' },
};

export const statusLabels: Record<OrderStatus, string> = {
  pending: 'Pending', confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready for pickup',
  collected: 'Collected', rejected: 'Rejected', cancelled: 'Cancelled', 'not-collected': 'Not collected',
};

/** Whether this status gives reserved units back to sellable stock. */
export const releasesStock = (status: OrderStatus) => status === 'rejected' || status === 'cancelled' || status === 'not-collected';

/**
 * Checks one lifecycle step. Returns the next status, or a readable problem with an HTTP status
 * (403 wrong actor, 409 the order is no longer in a state that allows this, 422 too early).
 */
export function checkTransition(transition: Transition, current: OrderStatus, actor: OrderActor, now: Date, pickupAt: Date):
  { to: OrderStatus } | { problem: string; status: 403 | 409 | 422 } {
  const rule = rules[transition];
  if (rule.actor !== actor) return { problem: 'You cannot make this change to the order.', status: 403 };
  if (!rule.from.includes(current)) {
    if (transition === 'cancel' && current === 'ready') {
      return { problem: 'This order is ready for pickup and can no longer be cancelled online. Contact the pharmacy.', status: 409 };
    }
    return { problem: `This order is ${statusLabels[current].toLowerCase()}, so it cannot be changed this way. Reload the order.`, status: 409 };
  }
  if (transition === 'not-collected' && now.getTime() < pickupAt.getTime() + 30 * 60_000) {
    return { problem: 'An order can be marked as not collected only after its 30-minute pickup window ends.', status: 422 };
  }
  return { to: rule.to };
}

const text = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value));
export const orderReference = z.string().trim().toUpperCase().regex(/^SC-[A-Z0-9]{8}$/);
const revision = z.number().int().min(0).max(1_000_000_000);

export const stepInput = z.strictObject({ revision });
export const rejectInput = z.strictObject({ revision, reason: text(3, 240) });
export const notCollectedInput = z.strictObject({ revision, reason: text(3, 240).optional() });
export const paymentMethods = ['cash', 'card', 'mobile-banking'] as const;
export const counterPayment = z.strictObject({
  method: z.enum(paymentMethods),
  amountPoisha: z.number().int().min(1).max(1_000_000_000),
  receiptNumber: text(1, 60).optional(),
});
export const handoverInput = z.strictObject({
  reference: orderReference,
  revision,
  prescriptionChecked: z.boolean().optional(),
  payment: counterPayment.optional(),
});
export type HandoverInput = z.infer<typeof handoverInput>;

export const orderListQuery = z.object({
  status: z.enum([...orderStatuses, 'active', 'all']).default('active'),
  reference: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,11}$/).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

const money = (poisha: number) => `BDT ${(poisha / 100).toFixed(2)}`;

/**
 * Collection checks: the reference shown by the patient matches, any prescription-only line was checked,
 * and the counter payment covers exactly the order total unless no counter payment is due.
 */
export function handoverProblem(
  order: { reference: string; totalPoisha: number; items: { prescriptionRequired?: boolean }[] },
  input: Omit<HandoverInput, 'revision'>,
  counterPaymentDue = true,
): string | null {
  if (input.reference !== order.reference) return 'The pickup reference does not match this order.';
  if (order.items.some(item => item.prescriptionRequired) && input.prescriptionChecked !== true) {
    return 'This order contains prescription-only medicine. Check the prescription and confirm it before handover.';
  }
  if (counterPaymentDue && !input.payment) return 'Record the payment received at the counter before handover.';
  if (input.payment && input.payment.amountPoisha !== order.totalPoisha) {
    return `The payment received must equal the order total of ${money(order.totalPoisha)}.`;
  }
  return null;
}
