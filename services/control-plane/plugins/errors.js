'use strict'

const createError = require('@fastify/error')

const ERROR_PREFIX = 'PLT_CONTROL_PLANE'

module.exports = {
  GenerationNotFound: createError(
    `${ERROR_PREFIX}_GENERATION_NOT_FOUND`, 'Generation with id "%s" not found', 404
  ),
  GenerationAlreadyExists: createError(
    `${ERROR_PREFIX}_GENERATION_ALREADY_EXISTS`, 'Generation with a version "%s" already exists'
  ),
  NoGenerationsFound: createError(
    `${ERROR_PREFIX}_NO_GENERATIONS_FOUND`, 'No generations found'
  ),
  ApplicationNotFound: createError(
    `${ERROR_PREFIX}_APPLICATION_NOT_FOUND`, 'Application with id "%s" not found', 404
  ),
  ApplicationAlreadyExists: createError(
    `${ERROR_PREFIX}_APPLICATION_ALREADY_EXISTS`, 'Application with name "%s" already exists', 409
  ),
  InvalidApplicationName: createError(
    `${ERROR_PREFIX}_INVALID_APPLICATION_NAME`, 'Application name must not be empty', 400
  ),
  SkewProtectionDisabled: createError(
    `${ERROR_PREFIX}_SKEW_PROTECTION_DISABLED`,
    'Skew protection feature is not enabled (PLT_FEATURE_SKEW_PROTECTION)',
    501
  ),
  ApplicationConfigNotFound: createError(
    `${ERROR_PREFIX}_APPLICATION_SETTINGS_NOT_FOUND`, 'Config for "%s" application not found'
  ),
  DeploymentNotFound: createError(
    `${ERROR_PREFIX}_DEPLOYMENT_NOT_FOUND`, 'Deployment with id "%s" not found', 404
  ),
  DeploymentHasNoInstances: createError(
    `${ERROR_PREFIX}_DEPLOYMENT_HAS_NO_INSTANCES`, 'Deployment with id "%s" has no instances', 404
  ),
  FailedToCreateValkeyUser: createError(
    `${ERROR_PREFIX}_FAILED_TO_CREATE_VALKEY_USER`, 'Failed to create Valkey user: %s'
  ),
  FailedToCreateElastiCacheUser: createError(
    `${ERROR_PREFIX}_FAILED_TO_CREATE_ELASTICACHE_USER`, 'Failed to create ElastiCache user: %s'
  ),
  FailedToRemoveValkeyUser: createError(
    `${ERROR_PREFIX}_FAILED_TO_REMOVE_VALKEY_USER`, 'Failed to remove Valkey user: %s'
  ),
  InstanceNotFound: createError(
    `${ERROR_PREFIX}_INSTANCE_NOT_FOUND`, 'Application instance "%s" not found', 404
  ),
  MachineAssignedToDifferentImage: createError(
    `${ERROR_PREFIX}_MACHINE_ASSIGNED_TO_DIFFERENT_IMAGE`,
    'Machine "%s" is assigned to a different image "%s"'
  ),
  MachineAssignedToDifferentApplication: createError(
    `${ERROR_PREFIX}_MACHINE_ASSIGNED_TO_DIFFERENT_APPLICATION`,
    'Machine "%s" is assigned to a different application "%s"',
    400
  ),
  FailedToGetLock: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_LOCK`, 'Failed to get lock"'
  ),
  CannotCreateApplicationWithoutGenerationLock: createError(
    `${ERROR_PREFIX}_CANNOT_CREATE_APPLICATION_WITHOUT_GENERATION_LOCK`,
    'Cannot create an application without generation lock'
  ),
  CannotCreateGenerationWithoutGenerationLock: createError(
    `${ERROR_PREFIX}_CANNOT_CREATE_GENERATION_WITHOUT_GENERATION_LOCK`,
    'Cannot create a generation without generation lock'
  ),
  UnsupportedCacheProvider: createError(
    `${ERROR_PREFIX}_UNSUPPORTED_CACHE_PROVIDER`,
    'Requested Cache provider, "%s", is not supported'
  ),
  CacheProviderNotSetup: createError(
    `${ERROR_PREFIX}_CACHE_PROVIDER_NOT_SETUP`,
    'The setup function was not run for this Cache provider'
  ),
  FailedToGetInstanceDetails: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_INSTANCE_DETAILS`,
    'Failed to get application instance details'
  ),
  FailedToSaveUpdate: createError(
    `${ERROR_PREFIX}_FAILED_TO_SAVE_UPDATE`,
    'Failed to save update: %s'
  ),
  CannotCreateComplianceRule: createError(
    `${ERROR_PREFIX}_CANNOT_CREATE_COMPLIANCE_RULE`,
    'Failed to create compliance rule: %s'
  ),
  MissingMachineAuthContext: createError(
    `${ERROR_PREFIX}_MISSING_MACHINE_AUTH_CONTEXT`,
    'Missing machine auth context for machine "%s"',
    401
  ),
  MachineIdNotAuthorized: createError(
    `${ERROR_PREFIX}_MACHINE_ID_NOT_AUTHORIZED`,
    'Request machine id "%s" does not match the authenticated machine id "%s"',
    401
  ),
  MachineNamespaceNotFound: createError(
    `${ERROR_PREFIX}_MACHINE_NAMESPACE_NOT_FOUND`,
    'Machine "%s" namespace not found',
    400
  ),
  FailedToDecryptValkeyPassword: createError(
    `${ERROR_PREFIX}_FAILED_TO_DECRYPT_VALKEY_PASSWORD`,
    'Failed to decrypt valkey password for an application "%s"'
  ),
  FailedToGetMachineDetails: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_MACHINE_DETAILS`,
    'Failed to get machine details'
  ),
  FailedToGetMachinePorts: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_MACHINE_PORTS`,
    'Failed to get machine ports'
  ),
  FailedToSetMachineLabels: createError(
    `${ERROR_PREFIX}_FAILED_TO_SET_MACHINE_LABELS`,
    'Failed to set machine labels: %s'
  ),
  FailedToGetMachineState: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_MACHINE_STATE`,
    'Failed to get machine state: %s'
  ),
  ApplicationNameNotFound: createError(
    `${ERROR_PREFIX}_APPLICATION_NAME_NOT_FOUND`,
    'Application name not found for machine "%s"',
    400
  ),
  FailedToListGateways: createError(
    `${ERROR_PREFIX}_FAILED_TO_LIST_GATEWAYS`,
    'Failed to list gateways: %s'
  ),
  FailedToGetServicesByLabels: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_SERVICES_BY_LABELS`,
    'Failed to get services by labels: %s'
  ),
  FailedToApplyHTTPRoute: createError(
    `${ERROR_PREFIX}_FAILED_TO_APPLY_HTTPROUTE`,
    'Failed to apply HTTPRoute: %s'
  ),
  FailedToGetHTTPRoute: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_HTTPROUTE`,
    'Failed to get HTTPRoute: %s'
  ),
  FailedToDeleteHTTPRoute: createError(
    `${ERROR_PREFIX}_FAILED_TO_DELETE_HTTPROUTE`,
    'Failed to delete HTTPRoute: %s'
  ),
  VersionNotFound: createError(
    `${ERROR_PREFIX}_VERSION_NOT_FOUND`,
    'Version "%s" not found for application "%s"',
    404
  ),
  VersionLabelExpired: createError(
    `${ERROR_PREFIX}_VERSION_LABEL_EXPIRED`,
    'Version "%s" of application "%s" has expired; deploy with a new version label',
    409
  ),
  VersionDeploymentMismatch: createError(
    `${ERROR_PREFIX}_VERSION_DEPLOYMENT_MISMATCH`,
    'Version "%s" of application "%s" is already bound to another controller or image',
    409
  ),
  VersionRegistrationUnavailable: createError(
    `${ERROR_PREFIX}_VERSION_REGISTRATION_UNAVAILABLE`,
    'Version "%s" of application "%s" cannot be registered until its service is available',
    503
  ),
  VersionNotDraining: createError(
    `${ERROR_PREFIX}_VERSION_NOT_DRAINING`,
    'Version "%s" is not draining (current status: %s)',
    400
  ),
  DurableObjectsUnavailable: createError(
    `${ERROR_PREFIX}_DURABLE_OBJECTS_UNAVAILABLE`,
    'Cannot read the Durable Objects: %s',
    503
  ),
  DurableObjectsPodNotFound: createError(
    `${ERROR_PREFIX}_DURABLE_OBJECTS_POD_NOT_FOUND`,
    'The pod "%s" runs no Durable Objects of this application',
    404
  ),
  VersionNotExpirable: createError(
    `${ERROR_PREFIX}_VERSION_NOT_EXPIRABLE`,
    'Version "%s" cannot be expired from its current status: %s',
    400
  ),
  VersionNotStaged: createError(
    `${ERROR_PREFIX}_VERSION_NOT_STAGED`,
    'Version "%s" is not staged (current status: %s)',
    400
  ),
  VersionCannotPromote: createError(
    `${ERROR_PREFIX}_VERSION_CANNOT_PROMOTE`,
    'Version "%s" cannot be promoted (current status: %s): %s',
    400
  ),
  CannotExpireActiveVersion: createError(
    `${ERROR_PREFIX}_CANNOT_EXPIRE_ACTIVE_VERSION`,
    'Version "%s" is active and cannot be expired; promote another version first',
    400
  ),
  IllegalVersionTransition: createError(
    `${ERROR_PREFIX}_ILLEGAL_VERSION_TRANSITION`,
    'Illegal version state transition: "%s" -> "%s"',
    400
  ),
  InvalidVersioningMode: createError(
    `${ERROR_PREFIX}_INVALID_VERSIONING_MODE`,
    'Invalid versioning mode "%s" (expected observe, manage or advise)',
    400
  ),
  InvalidRoutingMode: createError(
    `${ERROR_PREFIX}_INVALID_ROUTING_MODE`,
    'Invalid skew routing mode "%s" (expected cookie or query)',
    400
  ),
  // Cookie pinning needs the edge to add a Set-Cookie response header. An ALB
  // cannot modify responses, so on ECS the mode is unsatisfiable rather than
  // merely discouraged: the route would be built and nothing would ever pin.
  RoutingModeNotSupportedByProvider: createError(
    `${ERROR_PREFIX}_ROUTING_MODE_NOT_SUPPORTED_BY_PROVIDER`,
    'Skew routing mode "%s" is not supported by the "%s" provider (its load balancer cannot set a response cookie); use "query"',
    400
  ),
  DeployTokenNotFound: createError(
    `${ERROR_PREFIX}_DEPLOY_TOKEN_NOT_FOUND`,
    'Deploy token "%s" not found for application "%s"',
    404
  ),
  FailedToUpdateController: createError(
    `${ERROR_PREFIX}_FAILED_TO_UPDATE_CONTROLLER`,
    'Failed to update controller: %s'
  ),
  FailedToDeleteDeployment: createError(
    `${ERROR_PREFIX}_FAILED_TO_DELETE_DEPLOYMENT`,
    'Failed to delete Deployment: %s'
  ),
  FailedToDeleteService: createError(
    `${ERROR_PREFIX}_FAILED_TO_DELETE_SERVICE`,
    'Failed to delete Service: %s'
  ),
  FailedToApplyDeployment: createError(
    `${ERROR_PREFIX}_FAILED_TO_APPLY_DEPLOYMENT`,
    'Failed to apply Deployment: %s'
  ),
  FailedToApplyService: createError(
    `${ERROR_PREFIX}_FAILED_TO_APPLY_SERVICE`,
    'Failed to apply Service: %s'
  ),
  FailedToApplySecret: createError(
    `${ERROR_PREFIX}_FAILED_TO_APPLY_SECRET`,
    'Failed to apply Secret: %s'
  ),
  // Applied routing could not find the Gateway (or ALB listener) it needs. A
  // failure rather than a no-op: callers tear down backends and confirm
  // activations on the strength of routing having been applied, and an empty
  // discovery result is indistinguishable from a transient read failure.
  NoGatewayAvailable: createError(
    `${ERROR_PREFIX}_NO_GATEWAY_AVAILABLE`,
    'No gateway available in namespace "%s" to route application "%s"',
    503
  ),
  FailedToApplyRoutePlan: createError(
    `${ERROR_PREFIX}_FAILED_TO_APPLY_ROUTE_PLAN`,
    'Failed to apply route plan: %s'
  ),
  // Distinct from the generic apply failure so the 409 the provider returns is
  // not flattened into a 500. Callers only need "this did not apply", but a stale
  // plan is a conflict with a newer one rather than a fault, and reads very
  // differently in logs and in an advise consumer's output.
  StaleRoutePlan: createError(
    `${ERROR_PREFIX}_STALE_ROUTE_PLAN`,
    'The listener already carries a newer route plan: %s',
    409
  ),
  RoutingGenerationChanged: createError(
    `${ERROR_PREFIX}_ROUTING_GENERATION_CHANGED`,
    'Routing generation for application "%s" changed from %s to %s before apply',
    409
  ),
  // An ALB has no path-rewrite action, so a path-routed application would
  // receive its external prefix unstripped and 404. Kubernetes strips it with a
  // URLRewrite filter that has no AWS equivalent. Refused rather than emitting
  // rules that cannot work.
  PathRoutingNotSupportedByProvider: createError(
    `${ERROR_PREFIX}_PATH_ROUTING_NOT_SUPPORTED_BY_PROVIDER`,
    'Application "%s" is path-routed, which the "%s" provider cannot serve (its load balancer cannot rewrite the request path); give the application a hostname',
    400
  ),
  DeployTokenScopeRequired: createError(
    `${ERROR_PREFIX}_DEPLOY_TOKEN_SCOPE_REQUIRED`,
    'This route resolves the application from a deploy token; call it with a deploy token',
    400
  )
}
