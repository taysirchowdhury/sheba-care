import { createLiveSocket } from './client';
import { useEffect } from 'react';

// F10: pickup order types, status wording and live updates shared by the patient and pharmacy screens.

export type OrderStatus = 'pending' | 'confirmed' | 'preparing' | 'ready' | 'collected' | 'rejected' | 'cancelled' | 'not-collected';
export interface OrderLine {
  productId: string; brand: string; generic?: string; strength: string; form: string; packageLabel: string; sellingUnit: string;
  quantity: number; unitPricePoisha: number; lineTotalPoisha: number; prescriptionRequired?: boolean;
}
export interface StatusChange { status: OrderStatus; at: string; actor?: 'patient' | 'pharmacy'; reason?: string }
export interface PickupOrder {
  reference: string; patientName: string; pharmacyName: string; pharmacyAddress: string; items: OrderLine[];
  totalPoisha: number; pickupAt: string; status: OrderStatus; paymentMethod: string; createdAt: string;
  statusHistory: StatusChange[]; revision: number; paymentStatus: 'unpaid' | 'paid-at-counter' | 'sandbox-test-paid';
  rejectionReason?: string; collectedAt?: string; sandboxPaidAt?: string;
}

export const statusLabel: Record<OrderStatus, string> = {
  pending: 'Waiting for the pharmacy', confirmed: 'Confirmed', preparing: 'Being prepared', ready: 'Ready for pickup',
  collected: 'Collected', rejected: 'Rejected by the pharmacy', cancelled: 'Cancelled', 'not-collected': 'Not collected',
};
/** Shorter names for pharmacy staff, who see many orders at once. */
export const staffStatusLabel: Record<OrderStatus, string> = {
  pending: 'New', confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready', collected: 'Collected',
  rejected: 'Rejected', cancelled: 'Cancelled by patient', 'not-collected': 'Not collected',
};
const tone: Record<OrderStatus, string> = {
  pending: 'stock-low', confirmed: 'order-progress', preparing: 'order-progress', ready: 'stock-in',
  collected: 'order-done', rejected: 'stock-out', cancelled: 'stock-out', 'not-collected': 'stock-out',
};
export const activeStatuses: OrderStatus[] = ['pending', 'confirmed', 'preparing', 'ready'];
export const patientCanCancel = (status: OrderStatus) => status === 'pending' || status === 'confirmed' || status === 'preparing';
/** Payment wording. A sandbox test payment always says plainly that no real money was received. */
export const sandboxPaidText = 'Sandbox test payment: no real money received';
export function paymentText(order: Pick<PickupOrder, 'paymentStatus'>, staff = false) {
  if (order.paymentStatus === 'sandbox-test-paid') return sandboxPaidText;
  if (order.paymentStatus === 'paid-at-counter') return staff ? 'Paid at the counter' : 'Paid at the pharmacy';
  return staff ? 'To be paid at the counter' : 'Pay at the pharmacy';
}
export const canTestPay = (order: Pick<PickupOrder, 'status' | 'paymentStatus'>) => activeStatuses.includes(order.status) && order.paymentStatus === 'unpaid';
export const needsPrescription = (order: Pick<PickupOrder, 'items'>) => order.items.some(item => item.prescriptionRequired);

export function StatusBadge({ status, staff = false }: { status: OrderStatus; staff?: boolean }) {
  return <span className={`stock-badge ${tone[status]}`}>{(staff ? staffStatusLabel : statusLabel)[status]}</span>;
}

const historyTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const stepText: Record<OrderStatus, string> = {
  pending: 'Order placed', confirmed: 'Confirmed by the pharmacy', preparing: 'Pharmacy started preparing', ready: 'Ready for pickup',
  collected: 'Collected', rejected: 'Rejected by the pharmacy', cancelled: 'Cancelled', 'not-collected': 'Marked as not collected',
};

/** Every recorded step, oldest first, with the time and any reason given. */
export function OrderTimeline({ order }: { order: Pick<PickupOrder, 'statusHistory'> }) {
  return <ol className="order-timeline">
    {order.statusHistory.map((entry, index) => <li key={index} className={`timeline-${entry.status}`}>
      <span>{entry.status === 'cancelled' && entry.actor === 'patient' ? 'Cancelled by the patient' : stepText[entry.status]}</span>
      <time dateTime={entry.at}>{historyTime.format(new Date(entry.at))}</time>
      {entry.reason && <p>{entry.reason}</p>}
    </li>)}
  </ol>;
}

/**
 * Refreshes when the server reports a change to one of this account's pickup orders. The server only sends
 * an invalidation, and only to the order's own patient and pharmacy; the page then re-reads the order.
 */
export function useOrderUpdates(refresh: () => void) {
  useEffect(() => {
    const socket = createLiveSocket();
    socket.on('connect', refresh);
    socket.on('pickup-orders:changed', refresh);
    const poll = window.setInterval(refresh, 10_000);
    return () => { window.clearInterval(poll); socket.disconnect(); };
  }, [refresh]);
}
