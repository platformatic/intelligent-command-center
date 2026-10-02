/**
 * TeamMember
 * A TeamMember
 */
export interface TeamMember {
  id?: string;
  createdAt?: string | null;
  role: string;
  teamId: string;
  userId: string;
}