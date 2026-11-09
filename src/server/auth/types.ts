import { Role } from '@prisma/client';

export interface UserSessionPayload {
  userId: string;
  username: string;
  fullName: string;
  role: Role;
  sessionId: string;
  expiresAtUtc: Date;
}

export interface LoginResult {
  status: 'AUTHENTICATED' | 'MFA_REQUIRED' | 'LOCKED' | 'INVALID_CREDENTIALS' | 'SERVICE_UNAVAILABLE'
    | 'RATE_LIMITED' | 'VERIFICATION_REQUIRED' | 'VERIFICATION_FAILED' | 'MFA_FAILED';
  sessionToken?: string;
  userId?: string;
  requiresMfa?: boolean;
  lockoutExpiresAt?: Date;
  message?: string;
  roomName?: string;
  expiresAtUtc?: Date;
}

export interface MfaSetupResult {
  secret: string;
  qrCodeUrl: string;
}

export interface AuthContext {
  userId: string;
  username: string;
  role: Role;
  fullName: string;
  sessionId: string;
}
