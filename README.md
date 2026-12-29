# Dashboard assistant proxy

This POC adds a floating PatternFly chat to the ODH/RHOAI dashboard. The launcher loads first. Opening chat loads the full panel, which keeps the transcript and draft during dashboard SPA navigation and starts fresh on reload. See [architecture](docs/architecture.md) for the design.

Like the OpenShift AI dashboard, the widget targets desktop browsers. There is no requirement to optimize the layout for phone-sized screens.

The header shows the model reported by Lightspeed when available. Otherwise it shows the configured model or **Lightspeed default**. Select the model name or the info icon beside it to open **Chat diagnostics**. It shows the session state and latest request outcome, HTTP status, time to first text, total time and token count when available. **New conversation** clears the request details.

On the dashboard, each prompt includes a short page description and a project namespace when the route identifies one. The transcript shows the context used for that turn. For example, on a project's Workbenches tab you can ask “Which workbenches are running in this project?” Retry keeps the original page context even after navigation. The placeholder preview omits dashboard context.

While waiting, chat shows elapsed time. When Lightspeed sends tool events, chat also shows each tool's name and status. The native Lightspeed configuration that merges server-managed MCP tools hides their events, so those calls only show general activity. Stopping a reply cannot undo work already performed.

## Local widget preview

With Node 22+, npm and an active `oc login`, start Lightspeed on `127.0.0.1:8080` and run the widget over the placeholder dashboard.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:3000. Edits in [widget/](widget/) trigger an automatic rebuild. Reload the page to see them. Stop the server with Ctrl+C.

The [preview server](scripts/dev-server.mjs) defaults to `openai/rits/zai-org/glm-5-3`. To use another model, set `WFNAV_DEV_MODEL` before starting `npm run dev`. This setting only affects local preview.

The preview server uses the OpenAI JavaScript SDK to stream `/v1/responses` and reads the active `oc` token for each request. It forwards the token to Lightspeed and supplies the `MCP-HEADERS` expected by the local MCP configuration.

## Widget tests

After `npm ci`, run `npx playwright install chromium` once and `npm test` to build the widget and exercise it in headless Chromium. The tests simulate Lightspeed streams locally and require no cluster login. They include preview HTTP checks with temporary loopback servers. Run `go test ./...` to check dashboard shell injection. Simulation is limited to tests. The interactive preview uses Lightspeed.

## Build the widget and proxy

With Node 22+, npm and Go 1.24+, run these commands from the repository root.

```sh
npm ci
npm run build
go build .
```

Run `npm run measure` to rebuild and report the raw and gzip sizes of the launcher and panel assets.

The [build script](scripts/build.mjs) writes the minified widget and its assets to `assets/`. The Go proxy reads that directory at runtime by default. Building the whole Go package includes both [main.go](main.go) and [inject.go](inject.go).

## Dashboard sessions

The widget checks the dashboard's same-origin `GET /api/status` endpoint while chat is open. If your session expires, sign in through the dashboard in a new tab and return to chat. Use **Recheck session** if needed, then **Retry** to send the failed prompt again. The widget keeps the transcript and draft in memory and never resends a request automatically. Local preview uses `oc login` instead.

## OpenShift chat endpoint

The widget posts a streaming Responses request to `/__assistant/responses` by default. Configure an exact Gateway path for it, rewrite the upstream path to `/v1/responses`, and route it to the OAuth-protected Lightspeed service. Set up OAuth login before chat requests and have the trusted authentication layer supply the logged-in user's access token as the upstream `Authorization: Bearer` header. Strip caller-supplied token forwarding headers and restrict access to the authenticated backend. Use Lightspeed Kubernetes authentication and configure `rhoai-mcp` with `authorization_headers.Authorization: kubernetes` to propagate that identity. Verify both services accept the issued token and that the Gateway streams through to the browser. Enable Lightspeed's `agent_step_persistence` when using the agent-loop Responses endpoint so follow-ups can reload prior turns.

For a separate browser-accessible Lightspeed origin, set `WFNAV_RESPONSES_URL` to the full HTTPS Responses endpoint at build time. Allow the dashboard's exact origin, credentialed requests, POST, and the widget's request headers in Lightspeed CORS. Establish a login session supported by the browser for that origin and allow the endpoint in the dashboard's `connect-src` policy if present. The endpoint must return SSE to an authenticated request. The browser sends session cookies according to their scope and its cookie policy. Shared service credentials stay in server configuration.

The Docker build accepts `WFNAV_RESPONSES_URL` and `WFNAV_RESPONSES_MODEL` as build arguments. With no model override the cluster uses the Lightspeed default. The chat route belongs to the Lightspeed deployment and bypasses the dashboard Go proxy.

## OpenShift gateway opt-in

Push to the default branch to build `ghcr.io/tarilabs/wfnav-ui-proxy:latest` for AMD64 and ARM64. Set the GHCR package to public for anonymous cluster pulls, or configure an image pull secret.

Find the actual dashboard route and service first. The upstream must be the authenticated dashboard endpoint. If an upstream gateway provides authentication, include that gateway in the request path.

```sh
oc get route,httproute -A | rg 'rh-ai|dashboard'
oc get svc,networkpolicy -n redhat-ods-applications
```

The [deploy script](deploy.sh) renders the proxy Deployment, Service, service CA ConfigMap, gateway HTTPRoute, and both launcher links. It assumes the authenticated dashboard service is `rhods-dashboard:8443` in `redhat-ods-applications` and the gateway is `openshift-ingress/data-science-gateway`. It reads `ConsoleLink/rhodslink` from your current `oc` context and uses its HTTPS origin for both `DASHBOARD_PUBLIC_ORIGIN` and the launcher links. The account applying the manifest needs permission to manage cluster-scoped ConsoleLinks.

```sh
oc whoami --show-server
./deploy.sh | oc apply --dry-run=server -f -
./deploy.sh | oc apply -f -
```

If a NetworkPolicy limits dashboard ingress, allow the proxy pods labeled `app=wfnav-ui-proxy` to reach the dashboard UI port. Kustomize generates a new config hash whenever its values change. Older generated ConfigMaps from previous applies can be identified by the `wfnav-ui-proxy-config-` prefix and removed after confirming the Deployment has switched to the current one.

The nine-dot menu shows **Enable WFNav** and **Disable WFNav** under **WFNav (experiments)**. Enable opens `/__assistant/enable`, which sets an eight-hour pilot cookie and redirects to the dashboard. Disable opens `/__assistant/disable` and clears the cookie. The gateway uses the cookie to select the proxy backend. The existing dashboard route still handles ordinary requests, and the cookie grants no access by itself. Check login, logout, direct deep links, and SPA navigation with and without the cookie.

To remove the deployment, run `./deploy.sh | oc delete -f -` and remove any proxy-specific NetworkPolicy.

If migrating from the former separate-host pilot, applying the new overlay does not remove its existing OpenShift Route. After verifying gateway opt-in, remove that old Route separately with `oc delete route wfnav-ui-proxy -n redhat-ods-applications`, adjusting the namespace if necessary.
