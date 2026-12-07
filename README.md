# Routeboard

Routeboard is a dispatch planning sandbox for pallet deliveries. It turns depot, job, and fleet data into a route preview and a local dispatch draft. The included Singapore scenario has 12 fictional stops, five fictional drivers, and two pickup warehouses.

## Run locally

Use Node.js 20 or later. The server and tests use Node's built-in modules.

```sh
npm test
npm start
```

Open <http://127.0.0.1:3000>. The landing page links to the sandbox state. Use the API to prepare, preview, and apply routes. The frontend integration guide includes the JSON contracts for wiring up a dispatch UI. [Frontend API contract](docs/FRONTEND_CONTRACT.md)

| Operation | What it does |
| --- | --- |
| Fleet and setup | Adjust driver attendance and shifts, vehicle classes and loads, delivery windows, and loading times. |
| Dispatch locks | Pin a driver, lock an arrival time, or preserve the order of selected deliveries. |
| Local Sandbox Preview Solver | Preview a deterministic route using approximate straight-line travel. Sandbox mode works without an account or credentials. |
| Google Route Optimization | Optionally validate the request or run a live solve using your own Google Cloud project. Live solves require explicit confirmation and may incur charges. |
| ERP snapshot | Optionally load normalized planning inputs from a read-only HTTPS endpoint. Draft changes stay in the current process. |

See how Routeboard models preloaded deliveries and warehouse pickups, checks provider output, and prevents stale previews from overwriting edits. [Architecture](docs/ARCHITECTURE.md)

Use your own credentials to enable Google. [Google setup](docs/GOOGLE-SETUP.md)

Routeboard is available under the [MIT License](LICENSE).
