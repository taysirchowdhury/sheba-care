import { Types } from 'mongoose';
import type { Server } from 'socket.io';
import { authenticateSocket } from '../auth/socketAuth';
import { canManageDoctor, isStaffRole, type AuthUser } from '../auth/access';
import { queueEvents } from '../events/queueEvents';
import { getBroadcastData, getSessionSnapshot } from '../services/queueService';
import { QueueSession } from '../models/QueueSession';

/** Server -> client events */
export const QUEUE_SNAPSHOT = 'queue:snapshot'; // staff room: full live queue
export const QUEUE_MY_STATUS = 'queue:my-status'; // one patient: only their own place

const sessionRoom = (id: string) => `queue:session:${id}`;
const userRoom = (id: string) => `user:${id}`;

const RECENT_TERMINAL_WINDOW_MS = 60_000;

let activeHandler: ((payload: { sessionId: string }) => void) | null = null;

/**
 * Authorisation model
 *  - Connection requires a valid JWT.
 *  - Every socket joins its own private room (patients receive only their own status there).
 *  - Staff rooms are joined only through `queue:subscribe`, which re-checks that the user
 *    may manage that doctor (or is an admin reading the queue). Clients can never emit data
 *    to other clients.
 *  - Events fire only from queueEvents, i.e. after a successful database write.
 *  - Broadcasts are serialized and coalesced per sessionId so clients never receive
 *    out-of-order stale snapshots under rapid concurrent updates.
 */
export function registerQueueSockets(io: Server) {
  io.use(authenticateSocket);

  // Track active entry IDs per session so terminal updates (completed/cancelled) are sent
  // once per entry without re-emitting older finished entries for the same patient.
  const lastActiveEntries = new Map<string, Set<string>>();
  const inFlight = new Set<string>();
  const pending = new Set<string>();

  async function broadcastSession(sessionId: string) {
    if (!Types.ObjectId.isValid(sessionId)) return;
    if (inFlight.has(sessionId)) {
      pending.add(sessionId);
      return;
    }
    inFlight.add(sessionId);
    try {
      do {
        pending.delete(sessionId);
        const { snapshot, patientViews } = await getBroadcastData(sessionId);
        io.to(sessionRoom(sessionId)).emit(QUEUE_SNAPSHOT, snapshot);

        const prevActive = lastActiveEntries.get(sessionId);
        const nextActive = new Set<string>();
        const now = Date.now();

        for (const item of patientViews) {
          if (item.isActive) {
            nextActive.add(item.view.entryId);
            io.to(userRoom(item.patientId)).emit(QUEUE_MY_STATUS, item.view);
            continue;
          }
          const wasActive = prevActive ? prevActive.has(item.view.entryId) : false;
          const terminalAt = item.completedAt?.getTime() ?? item.cancelledAt?.getTime() ?? 0;
          const recentlyFinished = !prevActive && terminalAt > 0 && now - terminalAt <= RECENT_TERMINAL_WINDOW_MS;
          if (wasActive || recentlyFinished) {
            io.to(userRoom(item.patientId)).emit(QUEUE_MY_STATUS, item.view);
          }
        }

        if (snapshot.session.status === 'closed') {
          lastActiveEntries.delete(sessionId);
        } else {
          lastActiveEntries.set(sessionId, nextActive);
        }
      } while (pending.has(sessionId));
    } catch (err) {
      console.error('[queue] broadcast failed', err);
    } finally {
      inFlight.delete(sessionId);
    }
  }

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthUser;
    socket.join(userRoom(user.id));

    socket.on(
      'queue:subscribe',
      async (payload: { sessionId?: string }, ack?: (r: { ok: boolean; error?: string }) => void) => {
        try {
          if (!isStaffRole(user) && user.role !== 'admin') throw new Error('FORBIDDEN');
          const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
          if (!Types.ObjectId.isValid(sessionId)) throw new Error('INVALID_SESSION_ID');
          const session = await QueueSession.findById(sessionId).select('doctorId');
          if (!session) throw new Error('SESSION_NOT_FOUND');
          if (user.role !== 'admin' && !canManageDoctor(user, String(session.doctorId))) {
            throw new Error('FORBIDDEN');
          }
          const sid = String(session._id);
          await socket.join(sessionRoom(sid));
          socket.emit(QUEUE_SNAPSHOT, await getSessionSnapshot(sid));
          ack?.({ ok: true });
        } catch (e) {
          ack?.({ ok: false, error: e instanceof Error ? e.message : 'ERROR' });
        }
      },
    );

    socket.on('queue:unsubscribe', (payload: { sessionId?: string }) => {
      if (typeof payload?.sessionId === 'string') socket.leave(sessionRoom(payload.sessionId));
    });
  });

  if (activeHandler) {
    queueEvents.off('session:changed', activeHandler);
  }
  activeHandler = ({ sessionId }: { sessionId: string }) => {
    void broadcastSession(sessionId);
  };
  queueEvents.on('session:changed', activeHandler);
}
