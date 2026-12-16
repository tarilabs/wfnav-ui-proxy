# Dashboard assistant proxy

This POC adds a floating PatternFly chat to the ODH/RHOAI dashboard. Each message gets the local reply “I cannot do that yet.” The launcher, transcript and draft stay in the same React tree during dashboard SPA navigation and start fresh on reload. See [PLAN.MD](PLAN.MD) for the design.

## Local run

With Node 22+, npm and Go 1.24+, start a local dashboard and run the proxy against its origin. Replace port 8081 with the dashboard's actual port.

```sh
npm ci
npm run build
DASHBOARD_UPSTREAM=http://127.0.0.1:8081 LISTEN_ADDR=127.0.0.1:8080 go run .
```

Open http://127.0.0.1:8080, send a message, then navigate to a dashboard page with the chat open. Open that second page directly to check deep-link injection. Use Maximize and Restore to check both layouts.

Go serves the React build from `assets/` relative to its working directory. The container ships those files at `/app/assets`. Set `WIDGET_ASSETS_DIR` to use a different build directory, such as a volume mounted in the proxy container. Run `npm run build` to refresh the default build locally. Go reads asset files on each request, so changes to files in the served directory take effect on browser reload without recompiling Go or restarting the process.

## OpenShift pilot

Push to the default branch to build `ghcr.io/tarilabs/wfnav-ui-proxy:latest` for AMD64 and ARM64. Set the GHCR package to public for anonymous cluster pulls, or configure an image pull secret.

Find the actual dashboard route and service first. The upstream must be the authenticated dashboard endpoint. If an upstream gateway provides authentication, include that gateway in the request path.

```sh
oc get route,httproute -A | rg 'rh-ai|dashboard'
oc get svc,networkpolicy -n redhat-ods-applications
```

The example [pilot overlay](deploy/overlays/pilot/kustomization.yaml) assumes the authenticated dashboard service is `rhods-dashboard:8443` in `redhat-ods-applications`, uses an OpenShift service-serving certificate, and accepts the pilot hostname for authentication. The manifests deploy the published image, expose a Service and an edge TLS Route, and mount the injected OpenShift service CA.

Copy the example into the ignored local overlay and edit its `kustomization.yaml`. Set `namespace`, `DASHBOARD_UPSTREAM`, and `PILOT_HOST` to the values for your installation. The hostname sets both the Route host and the proxy's forwarded public origin.

```sh
cp -R deploy/overlays/pilot deploy/overlays/local
# Edit deploy/overlays/local/kustomization.yaml.
oc kustomize deploy/overlays/local
oc apply -k deploy/overlays/local
```

If a NetworkPolicy limits dashboard ingress to router namespaces, add pilot-specific ingress from the proxy pods labeled `app=wfnav-ui-proxy` to the dashboard UI port. Check login, logout, direct deep links and SPA navigation through the pilot URL. If sign-in returns to the original dashboard hostname, check the gateway or OAuth client's configured callback and cookie scope.

Remove the pilot with `oc delete -k deploy/overlays/local` and remove any pilot-specific NetworkPolicy. Kustomize generates a new config hash whenever its values change. Older generated ConfigMaps from previous applies can be identified by the `wfnav-ui-proxy-config-` prefix and removed after confirming the Deployment has switched to the current one.

### Opt-in through the dashboard gateway

The [gateway overlay](deploy/overlays/gateway/kustomization.yaml) adds a separate HTTPRoute to the existing authenticated Gateway. It selects the proxy when the browser sends the `__Host-wfnav-pilot=enabled` cookie. Ordinary requests continue to match the dashboard's existing HTTPRoute. The cookie selects a backend and grants no access by itself.

With the proxy Deployment and Service already running, copy the overlay. Leave `spec.hostnames` unset to share the existing dashboard route’s hostname matching. Confirm the route namespace and Gateway reference against the installation. This overlay adds no environment variables. The proxy continues to use the values in the local pilot overlay.

```sh
cp -R deploy/overlays/gateway deploy/overlays/local/gateway
# Adjust the Gateway reference or namespace if your installation differs.
oc apply --dry-run=server -k deploy/overlays/local/gateway
oc apply -k deploy/overlays/local/gateway
```

Open `/__assistant/enable` on the canonical dashboard origin and sign in normally if prompted. The gateway sets the pilot cookie for eight hours and redirects to the dashboard. Open `/__assistant/disable` on the same origin to clear it and return to the ordinary dashboard. To remove the opt-in route independently of the proxy, run `oc delete -k deploy/overlays/local/gateway`.

### Dedicated pilot hostname with its own sign-in

The [independent overlay](deploy/overlays/independent/kustomization.yaml) creates a separate Route, Service, Deployment and OpenShift OAuth client. The auth proxy handles browser sign-in and forwards the user's OpenShift access token to the Go proxy over pod loopback. The auth proxy routes MLflow and Catalog requests directly to their Kubernetes services using the same path mappings as the native gateway. Other requests go through the Go proxy to the dashboard service. The dashboard's auth sidecar reads the bearer token from `Authorization`. The dashboard backend uses the same token from `X-Forwarded-Access-Token` for Kubernetes API calls as the signed-in user. The existing dashboard Gateway and the cookie-based gateway pilot use their own resources.

Copy the example to the Git-ignored `deploy/overlays/local-independent` directory. Set `namespace`, `PILOT_HOST`, and `DASHBOARD_UPSTREAM` in its `kustomization.yaml`. Set `DASHBOARD_UPSTREAM` to the dashboard service's HTTPS origin. Verify the MLflow and Catalog services and path mappings in the local `oauth.yaml` against your installation. The pilot hostname determines both the Route and OAuth callback, so use a hostname covered by the cluster ingress certificate. In the local `credentials.yaml`, replace the placeholders with separate random secrets. For the OAuth client secret, use 32 random bytes encoded as hex. For the cookie secret, use 32 random bytes encoded as URL-safe base64 with padding. Keep the local credentials file private.

```sh
cp -R deploy/overlays/independent deploy/overlays/local-independent
chmod 600 deploy/overlays/local-independent/credentials.yaml
# Edit the local kustomization.yaml and credentials.yaml before applying.
oc apply --dry-run=server -k deploy/overlays/local-independent
oc apply -k deploy/overlays/local-independent
```

Open the pilot hostname in Chrome and sign in with OpenShift. Remove the independent pilot with `oc delete -k deploy/overlays/local-independent`. Avoid saving or sharing the rendered local overlay, which contains OAuth credentials.
