/**
 * VersionRegistry
 * A VersionRegistry
 */
export interface VersionRegistry {
  id?: string;
  appLabel: string;
  applicationId: string;
  approvalGeneration?: number | null;
  buildDeploymentId?: string | null;
  controllerName: string;
  createdAt?: string | null;
  deploymentId?: string | null;
  drainStatus?: {
    [name: string]: any;
  } | null;
  drainedAt?: string | null;
  expirePolicy?: string;
  expiredAt?: string | null;
  hostname?: string | null;
  mode?: string | null;
  namespace: string;
  overdueAt?: string | null;
  pathPrefix?: string;
  plan?: {
    [name: string]: any;
  } | null;
  serviceName: string;
  servicePort: number;
  status?: "active" | "draining" | "expired" | "pending-apply" | "pending-expire" | "staged";
  versionLabel: string;
}