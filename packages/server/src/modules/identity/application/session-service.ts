import type { StaffRole, UserRole } from '../../../shared/index.js';
import { generateToken, hashToken } from '../../../platform/crypto/index.js';
import type { IdentityDeps } from './deps.js';

export interface AuthContext {
  userId: string;
  role: UserRole;
  /** Read from the account on every request, so a change applies at once. */
  staffRole: StaffRole | null;
  sessionId: string;
  mfaVerified: boolean;
}

export interface StartedSession {
  /** Goes in the cookie. Never stored and never logged. */
  token: string;
  expiresAt: Date;
  persistent: boolean;
}

/** Creates a server-side session. A new token every time, so a session ID is never reused after sign-in. */
export async function startSession(
  deps: Pick<IdentityDeps, 'sessions' | 'clock'>,
  options: {
    userId: string;
    role: UserRole;
    persistent: boolean;
    mfaVerified: boolean;
    lifetimeMs: number;
  },
): Promise<StartedSession> {
  const now = deps.clock.now();
  const { token, hash } = generateToken();
  const expiresAt = new Date(now.getTime() + options.lifetimeMs);
  await deps.sessions.create({
    id: hash,
    userId: options.userId,
    role: options.role,
    persistent: options.persistent,
    mfaVerified: options.mfaVerified,
    createdAt: now,
    expiresAt,
  });
  return { token, expiresAt, persistent: options.persistent };
}

/**
 * Finds the signed-in person for a session token, or null. Expired sessions and inactive users do not count.
 * An administrator session also ends when it has been idle too long.
 */
export async function authenticate(
  deps: Pick<IdentityDeps, 'sessions' | 'users' | 'clock' | 'adminIdleMs'>,
  token: string,
): Promise<AuthContext | null> {
  const sessionId = hashToken(token);
  const session = await deps.sessions.find(sessionId);
  // The database removes expired sessions about once a minute, so the time is checked here as well.
  if (session === null || session.expiresAt.getTime() <= deps.clock.now().getTime()) return null;
  const user = await deps.users.findById(session.userId);
  if (user === null || user.status !== 'active' || user.role !== session.role) return null;
  if (session.role === 'admin' && session.mfaVerified) {
    const now = deps.clock.now();
    const lastSeen = session.lastSeenAt ?? session.createdAt;
    if (now.getTime() - lastSeen.getTime() >= deps.adminIdleMs) {
      await deps.sessions.delete(sessionId);
      return null;
    }
    await deps.sessions.touch(sessionId, now);
  }
  return {
    userId: session.userId,
    role: session.role,
    staffRole: user.staffRole,
    sessionId,
    mfaVerified: session.mfaVerified,
  };
}

export async function endSession(
  deps: Pick<IdentityDeps, 'sessions'>,
  sessionId: string,
): Promise<void> {
  await deps.sessions.delete(sessionId);
}
