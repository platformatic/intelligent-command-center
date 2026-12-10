/**
 * InvitationDelivery
 * A InvitationDelivery
 */
export interface InvitationDelivery {
  id?: string;
  attempts?: number;
  createdAt?: string | null;
  email: string;
  inviterName?: string | null;
  lastError?: string | null;
  status?: string;
  updatedAt?: string | null;
  userId: string;
}