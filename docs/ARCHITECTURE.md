# Architecture

`server.mjs` starts one Node HTTP process. It loads the fictional sandbox by default or reads a normalized ERP snapshot at startup. The browser gets JSON from `/api/` and static assets from `web/`. Each process holds one planning workspace with drafts keyed by date. Restarting clears edits and previews.

## Planning model

- `shared/domain.mjs` validates dates, locations, pallet quantities, hard limits, and explicit locks. A planning day follows Singapore time. A vehicle must be on duty, large enough for the job, and able to finish during the driver's shift. Pre-departure loading delays the earliest departure.
- `shared/optimizer.mjs` builds one Google shipment per eligible job. In single-depot mode the driver starts with every assigned pallet aboard and returns to the depot. In multi-warehouse mode the driver starts empty, picks up each shipment at its warehouse before delivering it, and returns empty. Pallets are encoded as integer thousandths. The running load cannot exceed the truck's capacity. Pinned jobs and time or sequence locks are required shipments.
- Hard delivery windows constrain the start of unloading. The driver must also complete service and return before the shift ends. Google receives configurable time, distance, fixed-vehicle and unassigned-job costs. The preparation response exposes the fleet and shipment counts and Google SKU category for the proposed request.
- `shared/sandbox-solver.mjs` tries feasible insertions in a deterministic order and ranks them by incremental time, distance and fixed vehicle cost. Warehouse pickups and their delivery are inserted together. Travel uses straight-line distance and an approximate speed. A skipped heuristic job can be feasible in a different plan.
- The Google parser checks references, the planning day, driver availability, compatible vehicles, exact locks and visit order, pickups, running loads, reported travel and service timing, and job accounting. Both solvers use the same route invariants. Synthetic Google response fixtures exercise the REST adapter without network access.

## Preview and apply

Prepare builds the request locally. Run builds from a snapshot, optionally sends the request to Google, and stores the verified result as an in-memory proposal. Apply looks up that result and compares its basis with the current planning state. The SHA-256 basis covers planning inputs, the process instance, and its revision. An edit, reset, or apply advances the revision when applicable. HTTP callers apply by proposal ID. They cannot provide replacement route data.

Google and ERP credentials stay on the server. Google calls have a timeout and no automatic retries. The HTTP server limits its request body, restricts origins and hosts, and checks that static files resolve inside the web root.

The default bind is `127.0.0.1`. Wildcard binds (`ROUTEBOARD_HOST=0.0.0.0` or `ROUTEBOARD_HOST=::`) accept loopback `Host` headers such as `localhost`, `127.0.0.1`, and `[::1]`. To accept a non-loopback host on a wildcard bind, set `ROUTEBOARD_ALLOWED_ORIGIN` to its full browser origin, such as `https://dispatch.example.test`. The server uses its hostname and any non-default port to check the `Host` header and uses the full origin to allow matching CORS `Origin` headers. Restricting `Host` prevents DNS rebinding from an unknown hostname.

For deployment, provide your own authentication, TLS, and access control for the whole application, including its API. The demo process has no user accounts or persistent storage.

## Optional ERP adapter

Set `ROUTEBOARD_MODE=erp` and `ERP_SNAPSHOT_URL` to your HTTPS snapshot endpoint. Optionally set `ERP_ACCESS_TOKEN` for Bearer authentication. The server issues a single GET at startup and fails startup if the response is unavailable or invalid. It ignores unknown fields and does not follow redirects.

Your adapter should return the `PlanningData` structure from the [typed contract](../shared/optimizer-contract.d.ts). Supply `date`, `depot`, `warehouses`, `drivers`, and `jobs`. Use an empty warehouse list for a single-depot snapshot with no pickup locations. `setup` and its individual fields are optional, and the server fills missing values with the sandbox defaults. Driver `loadingMinutes` and job `warehouseId`, `assignedDriverId`, `lockedStartSeconds`, and `lockedSequence` default to null. `driverPinned` defaults to false.

Configure your adapter to produce valid coordinates, IDs, explicit driver duty, arrival windows, and pallet counts before starting Routeboard. The server supports up to 20 drivers, 50 warehouses, and 1,000 jobs, with up to 200 jobs on one planning day. ERP mode does not enable sandbox reset or local heuristic solving. Local drafts can be prepared or edited, and Google solvers can be used when configured.

The model uses one vehicle per driver, one route per vehicle and day, and same-day shifts. Specialized truck road restrictions, driver breaks, live vehicle positions, and writeback to the ERP are outside this demo's planning model.
