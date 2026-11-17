/**
 * Instance
 * A Instance
 */
export interface Instance {
  id?: string;
  applicationId: string;
  createdAt?: string | null;
  deploymentId?: string | null;
  machineId: string;
  namespace: string;
  promotedGeneration?: number | null;
  status: "running" | "starting" | "stopped";
}