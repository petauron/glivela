export type LocalizedText = { en: string; "zh-CN": string };

export type CatalogSource = {
  id: string;
  displayName: string;
  url: string;
  publicKey: string;
  customCASet: boolean;
  bearerTokenSet: boolean;
  enabled: boolean;
  status: "pending" | "healthy" | "stale" | "failed" | "disabled" | "expired";
  refreshIntervalSeconds: number;
  fetchedAt?: string;
  checkedAt?: string;
  lastError?: string;
  catalogRevision?: number;
  expiresAt?: string;
};

export type CenterStatus = {
  version: string;
  agentInstallerAvailable: boolean;
  agentConnectionMode: AgentConnectionMode;
  agentConnectUrl: string;
};

export type AppData = {
  status: CenterStatus;
  centerUpdate: CenterUpdateStatus;
  sources: CatalogSource[];
  catalogSourcesError?: string;
  apps: AppView[];
  registryCredentials: RegistryCredential[];
  agents: AgentView[];
  deployments: Deployment[];
  organizations: Organization[];
  sites: Site[];
  applications: Application[];
  services: Service[];
  publications: Publication[];
  routes: Route[];
  integrations: Integration[];
  actions: Action[];
  threeXUIControllerMigrations: ThreeXUIControllerMigration[];
  systemDomain: SystemDomain;
  tailscaleFixedEndpoint?: TailscaleFixedEndpoint;
  centerRemoteAccess: CenterRemoteAccess | null;
  centerRemoteAccessError?: string;
};

export type RegistryCredential = {
  id: string;
  host: string;
  username: string;
  tokenSet: boolean;
  createdAt: string;
};

export type SystemEndpointAlias = {
  kind: "center" | "headscale";
  endpoint: string;
  transitionId: string;
  lifecycleState: "active" | "retiring" | "failed";
  retireAfter: string;
  certificateNotAfter?: string;
  lastError?: string;
};

export type SystemDomain = {
  namespace: string;
  centerUrl: string;
  headscaleUrl: string;
  cloudflareZone: string;
  aliases: SystemEndpointAlias[];
  activePublications: number;
  pendingCleanup: number;
  builtinHeadscale: boolean;
  cloudflareOAuthAvailable: boolean;
};

export type CenterUpdateStatus = {
  currentVersion: string;
  currentImageDigest?: string;
  latestVersion?: string;
  latestImageDigest?: string;
  imageMismatch?: boolean;
  updateAvailable: boolean;
  releaseCheckAvailable: boolean;
  automatic: boolean;
  state: "idle" | "queued" | "applying" | "succeeded" | "failed";
  targetVersion?: string;
  phase?: "queued" | "downloading" | "verifying" | "installing" | "validating" | "pulling" | "agent" | "restarting" | "health" | "reconciling" | "finalizing" | "agents" | "completed";
  progress?: number;
  message?: string;
  checkedAt?: string;
  updatedAt?: string;
  error?: string;
  agentRollout?: {
    targetVersion: string;
    total: number;
    updated: number;
    updating: number;
    pending: number;
    failed: number;
    offline: number;
    manual: number;
    blocked: number;
    claimsPaused: boolean;
  };
};

export type AgentConnectionMode = "lan" | "headscale" | "public";

export type AccessSessionSync = {
  status: "not_synced" | "pending" | "synced" | "partial" | "failed";
  total: number;
  updated: number;
  failedHosts?: string[];
  policyOverrideHosts?: string[];
};

export type CenterRemoteAccess = {
  available: boolean;
  enabled: boolean;
  hostname?: string;
  protectionMode?: "access" | "native";
  turnstileSiteKey?: string;
  audienceKind?: "email" | "email_domain";
  audienceValue?: string;
  status: "disabled" | "pending" | "configured" | "failed";
  lastError?: string;
  updatedAt?: string;
  accessSessionDuration?: string;
  accessSessionSync?: AccessSessionSync;
};

export type TailscaleFixedEndpoint = {
  available: boolean;
  enabled: boolean;
  endpoint: string;
  localAddress: string;
  detectedEndpoint: string;
  detectedLocalAddress: string;
  localAddressCandidates: NetworkCandidate[];
  status: "unavailable" | "disabled" | "configured" | "action_required";
  lastError?: string;
};

export type DiagnosticCount = { total: number; healthy: number; warning: number; failed: number; disabled?: number };

export type Diagnostics = {
  generatedAt: string;
  version: string;
  schema: number;
  nodes: DiagnosticCount;
  applications: DiagnosticCount;
  publications: DiagnosticCount;
  integrations: Integration[];
  recentErrors: Action[];
};

export type AgentView = {
  reinstall?: AgentReinstallOperation;
  id: string;
  name: string;
  version: string;
  operatingSystem: "linux";
  architecture: "amd64" | "arm64";
  status: "active" | "disabled";
  appliedInstallations: number;
  enrolledAt: string;
  lastSeenAt: string;
  connected: boolean;
  credentialRevoked: boolean;
  siteId: string;
  roles: string[];
  capabilities: { meridianAcceptance?: boolean; executorVersions?: Record<string, number>; runtimeCapabilities?: string[]; docker: boolean; gateway: boolean; tunnel: boolean; metrics: boolean; logs: boolean; ipQuality?: boolean; networkDiagnostics?: boolean; returnRoute?: boolean; bandwidthDiagnostics?: boolean; meridianLinkBandwidth?: boolean; hostProfile?: boolean };
  networkCandidates: NetworkCandidate[];
  publicEgress?: PublicEgress;
  networkProfile?: NetworkProfile;
  gatewayHealthy: boolean;
  runtimeRecovery?: "pending" | "reconciliation" | "landing" | "application" | "gateway" | "listener";
  runtimeRecoveryApplications?: Array<{
    appKey: string;
    applicationId?: string;
    reason: "state_incomplete" | "image_unavailable" | "health_check_failed" | "restore_failed";
  }>;
  tailscaleOwnership?: "managed" | "external" | "";
  remoteUpdateSupported: boolean;
  update?: AgentUpdate;
  removal?: { state: "pending" | "failed"; reason?: "shared_service" | "controller_unavailable" | "cleanup_failed" };
};

export type AgentUpdate = {
  id: string;
  targetVersion: string;
  state: "pending" | "running" | "installing" | "succeeded" | "failed";
  lastError?: string;
  updatedAt: string;
};

export type AgentReinstallOperation = {
  id: string; planRevision: string; state: "preparing" | "awaiting_enrollment" | "review_required" | "failed";
  privateIsolation: "pending" | "not_required" | "withdrawn";
  attempt: number;
  authorizedBy: string; previousFingerprint: string; replacementFingerprint: string;
  lastError: string; createdAt: string; updatedAt: string;
};

export type NetworkKind = "lan" | "headscale" | "public";
export type NetworkCandidate = { address: string; interface: string; kind: NetworkKind; observedAt: string };
export type PublicEgress = { address: string; bindAddress: string; mode: "direct" | "nat"; observedAt: string };
export type NetworkProfile = {
  serviceAddress: string;
  lanAddress?: string;
  headscaleAddress?: string;
  publicAddress?: string;
  publicBindAddress?: string;
  publicMode?: "direct" | "nat";
  enabledKinds: NetworkKind[];
  directPublic: boolean;
  publicVerifiedAt?: string;
  confirmedAt?: string;
  candidateObservedAt?: string;
};

export type AppView = {
  key: string;
  sourceId: string;
  fetchedAt: string;
  catalogRevision?: number;
  catalogExpiresAt?: string;
  installBlocked?: boolean;
  installBlockedReason?: string;
  manifestSha256?: string;
  managedConfigFields?: string[];
  permissionDetails?: string[];
  app: {
    id: string;
    version: string;
    packageRevision?: number;
    runtime?: { kind: string; version: number; requiredCapabilities?: string[] };
    name: LocalizedText;
    description: LocalizedText;
    hostAccess?: boolean;
    artifacts?: Array<{ name: string; operatingSystem: "linux"; architecture: "amd64" | "arm64"; url: string; sha256: string }>;
    homepage?: { service: string; path: string };
    services?: Array<{ name: string; protocol: "http" | "https"; containerPort: number; defaultHostPort?: number; hostPortField?: string; healthPath?: string; management?: boolean }>;
    config: Array<{
      key: string;
      type: "string" | "boolean" | "integer";
      label: LocalizedText;
      description: LocalizedText;
      required: boolean;
      secret: boolean;
      default?: string | boolean | number;
    }>;
  };
};

export type Organization = { id: string; name: string; createdAt: string; updatedAt: string };
export type Site = { id: string; organizationId: string; name: string; code: string; description: string; timezone: string; domainSuffix: string; status: string; gatewayNodes: string[]; gatewayStatus: string; createdAt: string; updatedAt: string };
export type ThreeXUIRole = "master" | "worker";
export type ThreeXUIBackup = { applicationId: string; revision: number; state: "pending" | "ready" | "failed"; sha256?: string; size: number; lastError?: string; updatedAt: string };
export type ThreeXUIControllerMigration = { id: string; kind: "replace" | "consolidate"; siteId: string; sourceApplicationId: string; targetApplicationId: string; backupRevision: number; state: "backing_up" | "restoring" | "switching" | "ready" | "failed"; step: "backup" | "restore" | "cleanup" | "convert_worker" | "switch" | "complete"; lastError?: string; failedWorkerApplicationId?: string; backup?: ThreeXUIBackup; createdAt: string; updatedAt: string };
export type Application = { id: string; name: string; nodeId: string; siteId: string; appKey: string; image: string; status: string; runtime: string; role?: ThreeXUIRole; controllerApplicationId?: string; nodeSyncStatus?: "pending" | "applying" | "ready" | "failed" | "stopped"; nodeSyncError?: string; restorePointState?: "pending" | "ready" | "failed"; restorePointAt?: string; installedVersion?: string; installedPackageRevision?: number; availablePackageRevision?: number; adoptionState?: "pending" | "ready" | "blocked"; adoptionError?: string; availableVersion?: string; updateAvailable: boolean; createdAt: string; updatedAt: string };
export type Service = { protocols?: ("vless" | "hy2")[]; id: string; applicationId: string; siteId: string; name: string; displayName?: string; regionCode?: string; protocol: "http" | "https" | "tcp" | "udp"; containerPort: number; hostPort: number; endpoint: string; source: "catalog" | "observed"; appProtocol?: string; management: boolean; observedListen?: string; status: string; lastError?: string; guardStatus?: "pending" | "hardening" | "ready" | "action_required"; guardSummary?: string; actionRequiredReason?: string; createdAt: string; updatedAt: string };
export type Region = { code: string; nameZh: string; prefix: string };
export type PublicationKind = "lan_gateway" | "headscale_gateway" | "public_direct" | "public_shared_443" | "cloudflare_tunnel";
export type PublicationIngress =
  | { owner: "site_gateway"; entryNodeId: string }
  | { owner: "application_node"; entryNodeId: string }
  | { owner: "tunnel_connector"; entryNodeId: string };
export type DNSRecordInstruction = { type: "A" | "CNAME"; name: string; value: string; proxy: boolean };
export type RealitySecurityCheckItem = { kind: "expected_fallback" | "openai_sni" | "cloudflare_sni" | "random_sni" | "no_sni"; status: "passed" | "failed" | "inconclusive"; reason: "expected_fallback_verified" | "expected_fallback_unavailable" | "unauthorized_destination_rejected" | "unauthorized_destination_reached" | "local_tls_termination" | "probe_timeout" | "probe_interrupted" };
export type RealitySecurityCheck = { status: "safe" | "affected" | "inconclusive"; scope: "remote" | "same_host"; checks: RealitySecurityCheckItem[]; checkedAt: string };
export type Publication = { id: string; serviceId: string; kind: PublicationKind; ingress: PublicationIngress; hostname: string; sniHostname?: string; dnsProvider: "manual" | "cloudflare" | "headscale"; dnsRecordId?: string; dnsRecord?: DNSRecordInstruction; tlsEnabled: boolean; certificateExpiresAt?: string; desiredRevision: number; appliedRevision: number; status: "pending" | "applying" | "ready" | "degraded" | "failed" | "stopped"; lastError?: string; actionRequired?: boolean; accessUrl?: string; securityCheck?: RealitySecurityCheck; createdAt: string; updatedAt: string };
export type Route = { id: string; publicationId: string; siteId: string; serviceId: string; gatewayNodeId: string; hostname: string; protocol: string; upstreams: string[]; tlsEnabled: boolean; status: string; desiredRevision: number; appliedRevision: number; lastError?: string; createdAt: string; updatedAt: string };
export type Integration = { kind: "headscale" | "cloudflare"; mode?: "builtin" | "external" | "oauth"; endpoint?: string; accountId?: string; zoneId?: string; secretSet: boolean; accessManagement?: boolean; turnstileManagement?: boolean; status: "configured" | "failed" | "disabled"; lastError?: string; updatedAt?: string; credentialStatus?: "ready" | "preparing" | "committing"; credentialExpiresAt?: string; dnsPolicy?: "system" | "custom"; dnsResolvers?: string[] };
export type Action = { id: string; taskId: string; agentId: string; kind: string; revision: number; event: "queued" | "claimed" | "lease_expired" | "succeeded" | "failed"; currentState?: string; message?: string; createdAt: string };

export type Deployment = {
  id: string;
  agentId: string;
  appKey: string;
  appVersion: string;
  state: "pending" | "running" | "succeeded" | "failed";
  operation: "install" | "upgrade" | "configure" | "uninstall";
  deleteData: boolean;
  accessUrl?: string;
  error?: string;
  reconciliationRequired?: boolean;
  applicationId?: string;
  oneTimeCredentials?: { username?: string; password?: string; setupToken?: string };
  oneTimeCredentialsAvailable?: boolean;
  createdAt: string;
  updatedAt: string;
};
