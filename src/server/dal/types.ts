import { Role } from '@prisma/client';

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: Role;
  fullName: string;
  isActive: boolean;
}

export interface SessionContext {
  session: {
    id: string;
    userId: string;
    expiresAtUtc: Date;
    ipAddress: string;
    userAgent: string;
  };
  user: AuthenticatedUser;
}

export class AuthenticationError extends Error {
  constructor(message = 'Unauthenticated') {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class AuthorizationError extends Error {
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Resource not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends Error {
  constructor(message = 'Resource state conflict') {
    super(message);
    this.name = 'ConflictError';
  }
}

export class ValidationError extends Error {
  constructor(message = 'Invalid input') {
    super(message);
    this.name = 'ValidationError';
  }
}
