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

The widget posts to `/__assistant/responses` on the dashboard origin. The gateway authenticates the browser session. The [Go handler](responses.go) forwards only the user's bearer credential to `POST /v1/responses` on LCore. It requires the exact dashboard Origin and JSON input. It streams the response and cancels upstream work on disconnect. LCore must use Kubernetes authentication, authorize the user for `/ls-access`, and propagate their identity to MCP. Enable agent step persistence for follow-ups.

Edit the ConfigMap generator in [kustomization.yaml](kustomization.yaml) and rerun the deployment to change settings without rebuilding the widget.

| Variable | Purpose |
| --- | --- |
| `LCORE_ORIGIN` | HTTPS service origin, initially `https://wfnav-lcore.rhoai-wfnav.svc:8443` |
| `LCORE_MODEL` | Server-selected model, initially `openai/rits/zai-org/glm-5-3` |
| `LCORE_TIMEOUT` | Total request duration including streaming, initially `300s` |
| `LCORE_MERGE_SERVER_TOOLS` | Value of `X-LCS-Merge-Server-Tools`, initially `true` |
| `DASHBOARD_UPSTREAM` | Dashboard service origin |
| `DASHBOARD_PUBLIC_ORIGIN` | Browser origin discovered by `deploy.sh` |

Use `make deploy` for the complete installation. The root Kustomization uses an example origin and covers only `rhoai-wfnav`. The script also renders the [gateway TLS rule](deploy/gateway/destinationrule.yaml), [dashboard resources](deploy/dashboard/kustomization.yaml) and ConsoleLinks. The namespace and LCore deployment must already exist.

## OpenShift gateway opt-in

Push to the default branch to build `ghcr.io/tarilabs/wfnav-ui-proxy:latest` for AMD64 and ARM64. Set the GHCR package to public for anonymous cluster pulls, or configure an image pull secret.

Find the actual dashboard route and service first. The upstream must be the authenticated dashboard endpoint. If an upstream gateway provides authentication, include that gateway in the request path.

```sh
oc get route,httproute -A | rg 'rh-ai|dashboard'
oc get svc,networkpolicy -n redhat-ods-applications
```

The [deploy script](deploy.sh) renders the proxy Deployment, Service, service CA ConfigMap, gateway HTTPRoute, and both launcher links. It assumes the authenticated dashboard service is `rhods-dashboard:8443` in `redhat-ods-applications` and the gateway is `openshift-ingress/data-science-gateway`. It reads `ConsoleLink/rhodslink` from your current `oc` context and uses its HTTPS origin for both `DASHBOARD_PUBLIC_ORIGIN` and the launcher links. The account applying the manifest needs permission to manage the WFNav DestinationRule in `openshift-ingress` and cluster-scoped ConsoleLinks.

```sh
oc whoami --show-server
make dry-run
make deploy
```

Use `make render` to inspect the complete YAML. `make dry-run` validates it on the current cluster without saving changes. After the image workflow publishes `:latest`, `make deploy` applies the manifests and waits up to ten minutes for rollout. If the Deployment generation stays unchanged, it restarts the proxy to pull the latest image. The target does not build or publish an image.

The gateway must support cross-namespace Service references and Istio DestinationRules. The WFNav rule configures TLS on port 8443 for the data science gateway. It uses the gateway's existing OpenShift service CA mount at `/var/run/secrets/kubernetes.io/serviceaccount/service-ca.crt` and requires the DNS name `wfnav-ui-proxy.rhoai-wfnav.svc`. Verify that mount and the gateway pod selector when moving to another cluster. The proxy verifies the dashboard and LCore service certificates using the mounted service CA. Restart the proxy after serving certificate or CA rotation to reload the files.

Check the rollout and confirm the route reports `Accepted=True` and `ResolvedRefs=True` for the data science gateway.

```sh
oc -n rhoai-wfnav rollout status deployment/wfnav-ui-proxy
oc -n redhat-ods-applications describe httproute wfnav-ui-proxy-opt-in
```

Before enabling the pilot, [verify the effective gateway TLS settings](docs/architecture.md#gateway-tls-verification). The shared wildcard rule skips certificate verification, so a successful request alone cannot confirm the WFNav rule took effect.

Kustomize generates a new config hash whenever its values change. Older generated ConfigMaps from previous applies can be identified by the `wfnav-ui-proxy-config-` prefix and removed after confirming the Deployment has switched to the current one.

The nine-dot menu shows **Enable WFNav** and **Disable WFNav** under **WFNav (experiments)**. Enable opens `/__assistant/enable`, which sets an eight-hour pilot cookie and redirects to the dashboard. Disable opens `/__assistant/disable` and clears the cookie. The gateway uses the cookie to select the proxy backend. The existing dashboard route still handles ordinary requests, and the cookie grants no access by itself. Check login, logout, direct deep links, and SPA navigation with and without the cookie.

To remove the deployment, run `./deploy.sh | oc delete -f -`.

If migrating from the former separate-host pilot, applying the new overlay does not remove its existing OpenShift Route. After verifying gateway opt-in, remove that old Route separately with `oc delete route wfnav-ui-proxy -n redhat-ods-applications`, adjusting the namespace if necessary.
