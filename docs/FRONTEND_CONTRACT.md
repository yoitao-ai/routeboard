# Frontend API contract

Call the API on the same origin as `web/`. Send `Content-Type: application/json` with JSON bodies. Requests and responses below use the exact property names in [optimizer-contract.d.ts](../shared/optimizer-contract.d.ts). Successful calls return HTTP 200. Browser CORS preflight uses `OPTIONS` and returns HTTP 204 for a known endpoint and allowed origin. Unknown input fields are rejected. Mutations and proposals are shared among tabs using the same server process.

## Planning time

`date` is a Singapore calendar date (`YYYY-MM-DD`). Shift and delivery-window settings use Singapore `HH:mm`. Route and timeline fields ending in `Seconds` are offsets from midnight on the relevant Singapore planning date, including when the browser is in a different time zone. For example, `32400` means 09:00. Display the offsets directly as local hours and minutes. `null` means the job has no scheduled time. The week begins on Monday.

## GET /api/health

Returns `HealthResponse`. Use `solvers` to enable the modes the server supports.

```json
{
  "ok": true,
  "mode": "sandbox",
  "nodeVersion": "22.19.0",
  "solvers": {
    "sandbox-heuristic": true,
    "google-validate": false,
    "google-live": false
  }
}
```

## GET /api/state

Returns `StateResponse`. The initial fixture has 12 jobs, 5 drivers, and 2 warehouses. All jobs start on June 15, 2026. The following example shows one member of each data collection and the first two days of the week. The actual `week` array always has seven entries.

```json
{
  "date": "2026-06-15",
  "depot": { "id": "harborline", "name": "Harborline Provisions", "latitude": 1.3217, "longitude": 103.7909 },
  "warehouses": [
    { "id": "west", "name": "Harborline West Warehouse", "latitude": 1.3231, "longitude": 103.7558 }
  ],
  "drivers": [
    {
      "id": "driver-1", "name": "Mira Vale", "onDuty": true, "vehicleClass": "small",
      "capacityPallets": 4, "shiftStart": "08:00", "shiftEnd": "16:30", "loadingMinutes": null
    }
  ],
  "jobs": [
    {
      "id": "stop-01", "name": "Fernhill Pantry", "date": "2026-06-15", "latitude": 1.3185,
      "longitude": 103.8134, "pallets": 2, "minVehicleClass": "small", "warehouseId": "west",
      "windowStart": "08:45", "windowEnd": "10:45", "assignedDriverId": null,
      "driverPinned": false, "lockedStartSeconds": null, "lockedSequence": null
    }
  ],
  "setup": {
    "routingMode": "single-depot", "loadingMinutes": 20, "pickupMinutes": 10, "unloadingMinutes": 15,
    "costs": { "perHour": 30, "perKilometer": 1.2, "fixedVehicle": 5, "unassignedPenalty": 500 }
  },
  "basis": "0000000000000000000000000000000000000000000000000000000000000000",
  "routes": [],
  "solverMode": null,
  "timeline": {
    "day": {
      "date": "2026-06-15",
      "entries": [
        { "jobId": "stop-01", "driverId": null, "startSeconds": null, "endSeconds": null, "source": "unassigned" }
      ]
    },
    "week": [
      {
        "date": "2026-06-15",
        "entries": [
          { "jobId": "stop-01", "driverId": null, "startSeconds": null, "endSeconds": null, "source": "unassigned" }
        ]
      },
      { "date": "2026-06-16", "entries": [] }
    ]
  }
}
```

Every displayed basis and proposal ID in the examples is a placeholder. Use the values returned by the server. `jobs` contains all dates. `routes` contains the applied routes for `date`. Use `timeline.day.entries` and `timeline.week[*].entries` to display assignments and join labels by ID. The effective assignment appears in the timeline. `Job.assignedDriverId` stores the explicit manual assignment, so it may be null for an optimized job. Timeline entries are sorted first by scheduled time and then by job ID. An empty applied proposal has a solver mode and no routes.

## POST /api/reset

Send an empty body or `{}`. Returns a fresh `StateResponse` with the original sandbox date, jobs, drivers, setup, and empty drafts. Clear the visible preview and replace local state with the response. Only available in sandbox mode.

## PATCH /api/setup

Send a `SetupPatch`. Any of its four keys may be omitted. A driver or job update requires its `id` and may include any mutable fields. Updates are atomic. Dates, shifts, capacities, and locks are validated before saving. On success, replace state using the returned `StateResponse`.

```json
{
  "date": "2026-06-15",
  "setup": { "routingMode": "multi-warehouse", "loadingMinutes": 25, "unloadingMinutes": 12 },
  "drivers": [
    { "id": "driver-2", "onDuty": false },
    { "id": "driver-3", "capacityPallets": 20, "loadingMinutes": null }
  ],
  "jobs": [
    { "id": "stop-01", "pallets": 2.5, "assignedDriverId": "driver-1", "driverPinned": true, "lockedStartSeconds": 32400 },
    { "id": "stop-02", "assignedDriverId": "driver-1", "lockedSequence": 2 }
  ]
}
```

Fleet and setup changes clear all applied routes. Job changes clear routes on the original and edited dates. Date selection alone keeps previously applied routes for other dates. When the basis changes, clear the current preview. A no-op patch preserves the basis.

Class order is `small < medium < large`. Pallets can have up to three decimal places. Loading duration accepts 0–180 minutes. Pickup and unloading duration accept 1–180 minutes. A driver's `loadingMinutes: null` uses the shared loading duration. `lockedStartSeconds` is a whole-second delivery start inside the job window. A lock or pin requires `assignedDriverId`. Sequence ranks are unique positive integers from 1 to 200 for the driver and day. They order ranked deliveries relative to each other and leave room for unranked stops and warehouse pickups.

To manually assign an unlocked job, send its `assignedDriverId`. It appears as a manual entry until a new route is applied. To retain that driver when optimizing, set `driverPinned: true`. To pin a routed job, get the driver from its route or the timeline and send that ID with the pin. Use `false` to unpin and `null` to clear either lock. Clear all three protections in the same patch or beforehand when moving a protected job to another driver or date.

## POST /api/optimize/prepare

Send `{}`, an empty body, or `{"validateOnly":true}`. Builds the model locally and returns `PrepareResponse`.

```json
{
  "date": "2026-06-15",
  "routingMode": "single-depot",
  "solvingMode": "DEFAULT_SOLVE",
  "basis": "0000000000000000000000000000000000000000000000000000000000000000",
  "canRun": true,
  "excludedJobs": [],
  "warnings": [],
  "estimate": {
    "estimatedApiCalls": 1,
    "shipmentCount": 12,
    "vehicleCount": 5,
    "tier": "fleet-routing",
    "tierNote": "Google derives the SKU from the vehicle count and measures usage in shipments. This preview reports no charges."
  }
}
```

`estimatedApiCalls` refers to a subsequent Google run. Preparation and the local sandbox preview each make zero external calls. `tier` can be `single-vehicle-routing`, `fleet-routing`, or `null` for validation and unavailable runs. Display shipment count, vehicle count, and tier without estimating charges. [Google usage and billing](https://developers.google.com/maps/documentation/route-optimization/usage-and-billing)

Build an exclusion list by joining each `jobId` to `jobs`. Example when all drivers are off duty

```json
{ "jobId": "stop-01", "reasons": ["NO_ON_DUTY_DRIVER"], "required": false }
```

A job may have multiple reasons. The code list is in `ExclusionReason`. `required: true` indicates a pin or lock blocks the run. If `canRun` is false, keep exclusions visible and disable the run button.

## POST /api/optimize/run

Send one of the following `RunRequest` objects. Supply the current prepared `basis` for all UI runs. The API requires it for `google-live`.

```json
{ "mode": "sandbox-heuristic", "basis": "0000000000000000000000000000000000000000000000000000000000000000" }
```

```json
{ "mode": "google-validate", "basis": "0000000000000000000000000000000000000000000000000000000000000000" }
```

```json
{
  "mode": "google-live",
  "basis": "0000000000000000000000000000000000000000000000000000000000000000",
  "authorized": true
}
```

A Google validation returns `ValidationResponse`, for example

```json
{
  "date": "2026-06-15",
  "basis": "0000000000000000000000000000000000000000000000000000000000000000",
  "solverMode": "google-validate",
  "valid": true,
  "validationErrors": []
}
```

Display errors by `displayName` and numeric `code`. Validation checks Google request data and produces no proposal. Route feasibility needs a solve.

The local sandbox and Google live modes return `{ "proposal": Proposal }`. Example with one sandbox job and only `driver-1` on duty. The full preview for the default fixture has three routes.

```json
{
  "proposal": {
    "proposalId": "00000000-0000-4000-8000-000000000000",
    "basis": "0000000000000000000000000000000000000000000000000000000000000000",
    "date": "2026-06-15",
    "solverMode": "sandbox-heuristic",
    "routes": [
      {
        "driverId": "driver-1", "startSeconds": 30000, "endSeconds": 32716,
        "visits": [
          { "jobId": "stop-01", "kind": "delivery", "startSeconds": 31500, "endSeconds": 32400 }
        ],
        "legs": [
          { "distanceMeters": 2526, "travelSeconds": 316 },
          { "distanceMeters": 2526, "travelSeconds": 316 }
        ],
        "path": [
          { "latitude": 1.3217, "longitude": 103.7909 },
          { "latitude": 1.3185, "longitude": 103.8134 },
          { "latitude": 1.3217, "longitude": 103.7909 }
        ],
        "encodedPolyline": null
      }
    ],
    "unassignedJobs": [],
    "excludedJobs": []
  }
}
```

`excludedJobs` were screened out before solving. `unassignedJobs` were eligible but produced no assigned route. A no-assignment run can still contain a valid proposal. Show both lists. A proposal expires after 15 minutes and the process keeps up to 12 at a time.

## POST /api/optimize/apply

Send only the proposal's two identifying fields.

```json
{
  "proposalId": "00000000-0000-4000-8000-000000000000",
  "basis": "0000000000000000000000000000000000000000000000000000000000000000"
}
```

Returns the full `StateResponse` with the applied routes, solver mode, updated timeline, and a new basis. Applying does not send data to Google or to the ERP. On `STALE_PROPOSAL`, discard the preview, reload state, and let the dispatcher run a new preview. On `PROPOSAL_NOT_FOUND`, run a fresh preview.

## Errors

All errors use the same JSON envelope.

```json
{
  "error": {
    "code": "STALE_PROPOSAL",
    "message": "Planning changed since this preview. Prepare a new preview."
  }
}
```

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `PLANNING_ERROR` | Input, solver selection, or planning rules prevent the action. |
| 400 | `CONSENT_REQUIRED` | Google live requires explicit confirmation. |
| 400 | `INVALID_JSON`, `INVALID_PATH` | Malformed JSON or path. |
| 403 | `FORBIDDEN_HOST`, `FORBIDDEN_ORIGIN`, `RESET_NOT_AVAILABLE` | Host or origin is outside the configured scope, or reset is unavailable in ERP mode. |
| 404 | `PROPOSAL_NOT_FOUND`, `NOT_FOUND` | Preview expired or was removed, or the endpoint or file is missing. |
| 405 | `METHOD_NOT_ALLOWED` | The HTTP method is unsupported. |
| 409 | `STALE_PROPOSAL`, `GOOGLE_BUSY` | Inputs changed, or another Google operation is pending. |
| 413 | `BODY_TOO_LARGE` | Request exceeds 64 KiB. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Use a JSON request body. |
| 500 | `INTERNAL_ERROR` | Unexpected failure. |
| 502 | `GOOGLE_AUTH_ERROR`, `GOOGLE_REQUEST_FAILED`, `GOOGLE_INVALID_RESPONSE`, `GOOGLE_OUTCOME_UNKNOWN` | OAuth, Google, response validation, or network failure. No automatic replay. |
| 503 | `GOOGLE_NOT_CONFIGURED` | Google solvers require server-side credentials. |

`GOOGLE_REQUEST_FAILED` can include an `error.status` field containing a recognized Google status such as `INVALID_ARGUMENT`. The response omits Google's error message and details.

## Dispatch workflow

1. **Fleet and setup.** Load health and state. Use the supported modes, drivers, routing setup, and job records returned by the server. Save edits with PATCH. Keep data from the last successful response if an edit fails.
2. **Prepare and confirm.** Show eligibility, warnings, and request counts. For Google live, explain that stops and vehicle constraints go to Google and that the request may be billed. Send `authorized: true` only after confirmation. Disable duplicate run actions while waiting.
3. **Preview.** Keep the proposal separate from the current draft. Label local results **Local Sandbox Preview Solver**. Do not show validation results as routes.
4. **Map and SVG.** Use latitude and longitude for depot, warehouse, and stop markers. Draw `path` as a connected list of points for sandbox routes or Google fallback. Decode `encodedPolyline` when present for Google road geometry. The fallback points connect the depot, each visit, and the depot return. Legs have one more member than visits. `legs[i]` leads into `visits[i]` and the final leg returns to the depot.
5. **Timeline.** Plot applied deliveries by driver and time from the state timeline. Render preview visits in a separate preview layer. Show jobs without a time in their manual driver lane or the unassigned list. Join `jobId` and `driverId` to labels. Switch the selected day with PATCH and use the week projection for the week view.
6. **Apply.** Post the preview ID and basis only after the dispatcher accepts the plan. Use the returned state to update the map and timeline.
