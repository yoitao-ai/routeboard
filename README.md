# Routeboard

Routeboard is a dispatch planning sandbox for pallet deliveries. It turns depot, job, and fleet data into a route preview and a local dispatch draft. The included Singapore scenario has 12 fictional stops, five fictional drivers, and two pickup warehouses.

## Run locally

Use Node.js 20 or later. The server and its tests use only Node's built-in modules: the repository root has no dependencies and no `npm install`.

```sh
npm test
npm start
```

Without `PORT`, the server listens on <http://127.0.0.1:3000>.

### Dispatch console (React + TypeScript + Vite + Tailwind CSS)

The dispatch UI lives in `web/` with its own `package.json`, so its dependencies never reach the server; its toolchain (Vite, Vitest, jsdom) needs Node.js 22.22.2 or later on the 22 LTS line, 24.15.0 or later on 24, or 26+, matching `engines` in `web/package.json`. The server itself still runs on Node.js 20. The console imports the API types straight from [shared/optimizer-contract.d.ts](shared/optimizer-contract.d.ts).

```sh
npm start                          # API on http://127.0.0.1:3000
cd web && npm install && npm run dev
```

Open the URL Vite prints. The dev server proxies `/api` to `http://127.0.0.1:3000`; set `VITE_API_TARGET` (for example `VITE_API_TARGET=http://127.0.0.1:4173 npm run dev`) when the API runs elsewhere.

```sh
cd web
npm run typecheck                  # strict TypeScript
npm test                           # Vitest + Testing Library
npm run build                      # static production build in web/dist
```

After building, open <http://127.0.0.1:3000> to use the console served by `npm start`. If the build is missing, that URL shows build instructions and the API remains available.

## Dispatch walkthrough

1. **Fleet setup.** In the left panel, use **Fleet** to set on-duty drivers, vehicle class, pallet capacity, shifts, and per-driver loading minutes, and **Setup** for shared service durations and soft cost weights. Pick the planning date and routing mode (single depot or multi-warehouse) in the top bar. Every change is saved atomically on the server; a rejected change shows the exact error code and keeps the last saved values.
2. **Stops and locks.** The **Stops** tab lists the day's deliveries with windows, pallets, and the effective driver and time. **Edit** opens the Pin & Lock dialog to assign a driver, pin it, lock a start time or a sequence rank, or clear every protection in one step.
3. **Prepare.** **Optimize Routes** opens the Prepare, Run, Preview & Apply drawer. Prepare builds the request locally with zero external calls and lists shipments, vehicles, warnings, and excluded jobs with readable reasons. Run stays disabled while a pinned or locked job is blocked.
4. **Run the Local Sandbox Preview Solver.** It is a deterministic heuristic with straight-line travel that runs inside this process, needs no account, and makes no external calls. Its routes are a planning preview, not road-accurate times.
5. **Inspect the map and timeline.** The preview is drawn dashed on the SVG map and in a separate Preview layer of the day timeline, next to the applied draft. Click a stop, route, or driver to see stops, distance, driving and service time, and departure and return. Drag to pan, scroll or use +/- to zoom, and **Fit** to reset. The week view switches the planning date.
6. **Apply to the local draft.** **Apply to Local Draft** replaces the draft routes for that day; **Discard Preview** leaves the draft untouched. If planning changed after the preview, the UI reloads the latest state and asks you to prepare again. Nothing is sent to Google or to the ERP when applying.

Google Route Optimization is optional and separate from the local solver. **Google Validate Only** and **Google Live Optimization** stay disabled until the server has your own Google Cloud credentials. A live solve sends stop locations, windows, loads, and vehicle constraints to Google, may be billed to your project, and only runs after you tick the confirmation. [Google setup](docs/GOOGLE-SETUP.md)

The UI and any custom client use the same JSON API. [Frontend API contract](docs/FRONTEND_CONTRACT.md)

| Operation | What it does |
| --- | --- |
| Fleet and setup | In the UI: driver on-duty status, vehicle class, pallet capacity, shift, and per-driver loading minutes; shared loading, pickup, and unloading durations and soft cost weights; and, in the job dialog, driver assignment, pins, and locks. Delivery windows are shown read-only; update them through the API (`PATCH /api/setup` with `jobs`) or an ERP snapshot. |
| Dispatch locks | Pin a driver, lock an arrival time, or preserve the order of selected deliveries. |
| Local Sandbox Preview Solver | Preview a deterministic route using approximate straight-line travel. Sandbox mode works without an account or credentials. |
| Google Route Optimization | Optionally validate the request or run a live solve using your own Google Cloud project. Live solves require explicit confirmation and may incur charges. |
| ERP snapshot | Optionally load normalized planning inputs from a read-only HTTPS endpoint. Draft changes stay in the current process. |

See how Routeboard models preloaded deliveries and warehouse pickups, checks provider output, and prevents stale previews from overwriting edits. [Architecture](docs/ARCHITECTURE.md)

Routeboard is available under the [MIT License](LICENSE).
