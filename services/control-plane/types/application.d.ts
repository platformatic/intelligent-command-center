/**
 * Application
 * A Application
 */
export interface Application {
  id?: string;
  createdAt?: string | null;
  deleted?: boolean | null;
  deletedAt?: string | null;
  name: string;
}