# Google Route Optimization setup

Google is optional. Start Routeboard with no Google configuration to run the Local Sandbox Preview Solver.

1. Select a Google Cloud project, enable billing, and enable `routeoptimization.googleapis.com`. [Cloud setup](https://developers.google.com/maps/documentation/route-optimization/cloud-setup)
2. Give the OAuth principal `routeoptimization.locations.use` on that project. The predefined Route Optimization Viewer role includes it. The principal must also have `serviceusage.services.use` on the project used for quota. The REST method uses the `cloud-platform` OAuth scope. [REST authorization](https://developers.google.com/maps/documentation/route-optimization/reference/rest/v1/projects/optimizeTours), [Route Optimization IAM roles](https://docs.cloud.google.com/iam/docs/roles-permissions/routeoptimization)
3. Export `GOOGLE_CLOUD_PROJECT` and an OAuth access token. For a local session using the active Google Cloud CLI identity

   ```sh
   export GOOGLE_CLOUD_PROJECT='<your-project-id>'
   export GOOGLE_ACCESS_TOKEN="$(gcloud auth print-access-token)"
   npm start
   ```

   Restart Routeboard with a fresh token when the exported token expires. An RSA service-account key JSON file is also supported via `GOOGLE_APPLICATION_CREDENTIALS`. Point that variable at a file outside the checkout. With that option, the server exchanges the signed assertion at Google's OAuth token endpoint and caches the resulting token until shortly before expiry. If both inputs are set, the exported access token is used.
4. Check `GET /api/health` for Google mode availability. Prepare first and inspect excluded jobs, vehicle and shipment counts, and the expected usage tier. Run `google-validate` to send a `VALIDATE_ONLY` request. Google documents that mode as unbilled. It validates the model and returns no routes. [Solving modes](https://developers.google.com/maps/documentation/route-optimization/reference/rest/v1/SolvingMode), [Usage and billing](https://developers.google.com/maps/documentation/route-optimization/usage-and-billing)
5. Use `google-live` with the current preparation basis and `authorized: true` when you are ready to send the planning inputs for a live solve. A live request may incur charges. Apply the resulting proposal separately to save the local draft.

Routeboard shows Google usage units and tier names. Pricing and usage are managed in Google Cloud. A failure before Routeboard receives a complete response can leave the upstream outcome unknown. Review usage and the provider response before making a fresh live request. [Usage and billing](https://developers.google.com/maps/documentation/route-optimization/usage-and-billing)
