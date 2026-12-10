/**
 * UserIdentity
 * A UserIdentity
 */
export interface UserIdentity {
  id?: string;
  connectionId: string;
  createdAt?: string | null;
  issuer: string;
  lastLoginAt?: string | null;
  subject: string;
  userId: string;
}