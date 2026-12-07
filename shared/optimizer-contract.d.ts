/** JSON contracts for the dispatch API. */
export type VehicleClass = 'small' | 'medium' | 'large';
export type RoutingMode = 'single-depot' | 'multi-warehouse';
export type DataMode = 'sandbox' | 'erp';
export type ProposalSolver = 'sandbox-heuristic' | 'google-live';
export type SolverMode = ProposalSolver | 'google-validate';
export type SolvingMode = 'DEFAULT_SOLVE' | 'VALIDATE_ONLY';
export type DateKey = string; // YYYY-MM-DD in Asia/Singapore.
export type ClockTime = string; // HH:mm in Asia/Singapore.
export type DaySeconds = number; // Seconds since planning-day midnight in Asia/Singapore.
export type Basis = string; // Opaque lowercase SHA-256 fingerprint.

export interface Point {
  latitude: number;
  longitude: number;
}

export interface Location extends Point {
  id: string;
  name: string;
}

export interface Driver {
  id: string;
  name: string;
  onDuty: boolean;
  vehicleClass: VehicleClass;
  capacityPallets: number;
  shiftStart: ClockTime;
  shiftEnd: ClockTime;
  loadingMinutes: number | null;
}

export interface Job extends Location {
  date: DateKey;
  pallets: number;
  minVehicleClass: VehicleClass;
  windowStart: ClockTime;
  windowEnd: ClockTime;
  warehouseId: string | null;
  assignedDriverId: string | null;
  driverPinned: boolean;
  lockedStartSeconds: DaySeconds | null;
  lockedSequence: number | null;
}

export interface CostWeights {
  perHour: number;
  perKilometer: number;
  fixedVehicle: number;
  unassignedPenalty: number;
}

export interface Setup {
  routingMode: RoutingMode;
  loadingMinutes: number;
  pickupMinutes: number;
  unloadingMinutes: number;
  costs: CostWeights;
}

export interface PlanningData {
  date: DateKey;
  depot: Location;
  warehouses: Location[];
  drivers: Driver[];
  jobs: Job[];
  setup: Setup;
}

export interface TimelineEntry {
  jobId: string;
  driverId: string | null;
  startSeconds: DaySeconds | null;
  endSeconds: DaySeconds | null;
  source: 'route' | 'manual' | 'unassigned';
}

export interface TimelineDay {
  date: DateKey;
  entries: TimelineEntry[];
}

export interface HealthResponse {
  ok: true;
  mode: DataMode;
  nodeVersion: string;
  solvers: Record<SolverMode, boolean>;
}

export interface StateResponse extends PlanningData {
  basis: Basis;
  routes: Route[];
  solverMode: ProposalSolver | null;
  timeline: { day: TimelineDay; week: TimelineDay[] };
}

export type ResetRequest = Record<string, never>;
export type ResetResponse = StateResponse;

export interface SetupPatch {
  date?: DateKey;
  setup?: Partial<Omit<Setup, 'costs'>> & { costs?: Partial<CostWeights> };
  drivers?: Array<Pick<Driver, 'id'> & Partial<Omit<Driver, 'id' | 'name'>>>;
  jobs?: Array<Pick<Job, 'id'> & Partial<Omit<Job, keyof Location>>>;
}

export type SetupResponse = StateResponse;

export type ExclusionReason =
  | 'DRIVER_OFF_DUTY'
  | 'VEHICLE_CLASS'
  | 'PALLET_CAPACITY'
  | 'TIME_WINDOW'
  | 'NO_ON_DUTY_DRIVER'
  | 'WAREHOUSE_REQUIRED';

export interface ExcludedJob {
  jobId: string;
  reasons: ExclusionReason[];
  required: boolean;
}

export interface PrepareRequest {
  validateOnly?: boolean;
}

export interface RequestEstimate {
  estimatedApiCalls: 0 | 1;
  shipmentCount: number;
  vehicleCount: number;
  tier: 'single-vehicle-routing' | 'fleet-routing' | null;
  tierNote: string;
}

export interface PrepareResponse {
  date: DateKey;
  routingMode: RoutingMode;
  solvingMode: SolvingMode;
  basis: Basis;
  canRun: boolean;
  excludedJobs: ExcludedJob[];
  warnings: string[];
  estimate: RequestEstimate;
}

export type RunRequest =
  | { mode: 'sandbox-heuristic' | 'google-validate'; basis?: Basis; authorized?: boolean }
  | { mode: 'google-live'; basis: Basis; authorized: true };

export interface Visit {
  jobId: string;
  kind: 'pickup' | 'delivery';
  startSeconds: DaySeconds;
  endSeconds: DaySeconds;
}

export interface Leg {
  distanceMeters: number;
  travelSeconds: number;
}

export interface Route {
  driverId: string;
  startSeconds: DaySeconds;
  endSeconds: DaySeconds;
  visits: Visit[];
  legs: Leg[];
  path: Point[];
  encodedPolyline: string | null;
}

export interface UnassignedJob {
  jobId: string;
  reason: 'GOOGLE_SKIPPED' | 'SANDBOX_NO_FEASIBLE_INSERTION';
}

export interface Proposal {
  proposalId: string;
  basis: Basis;
  date: DateKey;
  solverMode: ProposalSolver;
  routes: Route[];
  unassignedJobs: UnassignedJob[];
  excludedJobs: ExcludedJob[];
}

export interface ValidationResponse {
  date: DateKey;
  basis: Basis;
  solverMode: 'google-validate';
  valid: boolean;
  validationErrors: Array<{ code: number; displayName: string }>;
}

export type RunResponse = { proposal: Proposal } | ValidationResponse;
export type ApplyRequest = Pick<Proposal, 'basis' | 'proposalId'>;
export type ApplyResponse = StateResponse;

export type ErrorCode =
  | 'PLANNING_ERROR' | 'STALE_PROPOSAL' | 'PROPOSAL_NOT_FOUND' | 'CONSENT_REQUIRED'
  | 'GOOGLE_NOT_CONFIGURED' | 'GOOGLE_AUTH_ERROR' | 'GOOGLE_REQUEST_FAILED'
  | 'GOOGLE_INVALID_RESPONSE' | 'GOOGLE_OUTCOME_UNKNOWN' | 'GOOGLE_BUSY'
  | 'RESET_NOT_AVAILABLE' | 'INVALID_PATH' | 'INVALID_JSON' | 'BODY_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE' | 'FORBIDDEN_HOST' | 'FORBIDDEN_ORIGIN'
  | 'NOT_FOUND' | 'METHOD_NOT_ALLOWED' | 'INTERNAL_ERROR';

export interface ErrorResponse {
  error: { code: ErrorCode; message: string; status?: string };
}
