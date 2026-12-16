# Dashboard assistant proxy

This POC adds a floating PatternFly chat to the ODH/RHOAI dashboard. Each message gets the local reply “I cannot do that yet.” The launcher, transcript and draft stay in the same React tree during dashboard SPA navigation and start fresh on reload. See [architecture](docs/architecture.md) for the design.

## Local widget preview

With Node 22+ and npm, run the widget over a placeholder dashboard without Go or a cluster:

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:8080. Changes to the widget are rebuilt automatically; reload the browser to see them. The preview uses the same widget and local placeholder replies as the proxy. Stop the server with Ctrl+C.

## OpenShift gateway opt-in

Push to the default branch to build `ghcr.io/tarilabs/wfnav-ui-proxy:latest` for AMD64 and ARM64. Set the GHCR package to public for anonymous cluster pulls, or configure an image pull secret.

Find the actual dashboard route and service first. The upstream must be the authenticated dashboard endpoint. If an upstream gateway provides authentication, include that gateway in the request path.

```sh
oc get route,httproute -A | rg 'rh-ai|dashboard'
oc get svc,networkpolicy -n redhat-ods-applications
```

The [proxy overlay](deploy/overlays/proxy/kustomization.yaml) deploys the proxy and its Service, with the OpenShift service CA. It assumes the authenticated dashboard service is `rhods-dashboard:8443` in `redhat-ods-applications`.

Copy the example into the ignored local overlay and edit its `kustomization.yaml`. Set `namespace`, `DASHBOARD_UPSTREAM`, and `DASHBOARD_PUBLIC_ORIGIN` to the values for your installation. The public origin is the existing dashboard URL, without a path; the proxy uses it for forwarded host and scheme headers.

```sh
cp -R deploy/overlays/proxy deploy/overlays/local
# Edit deploy/overlays/local/kustomization.yaml.
oc kustomize deploy/overlays/local
oc apply -k deploy/overlays/local
```

If a NetworkPolicy limits dashboard ingress, allow the proxy pods labeled `app=wfnav-ui-proxy` to reach the dashboard UI port. Kustomize generates a new config hash whenever its values change. Older generated ConfigMaps from previous applies can be identified by the `wfnav-ui-proxy-config-` prefix and removed after confirming the Deployment has switched to the current one.

The [gateway overlay](deploy/overlays/gateway/kustomization.yaml) adds a separate HTTPRoute to the existing authenticated Gateway. It selects the proxy when the browser sends the `__Host-wfnav-pilot=enabled` cookie. Ordinary requests continue to match the dashboard's existing HTTPRoute. The cookie selects a backend and grants no access by itself.

With the proxy Deployment and Service already running, copy the overlay. Leave `spec.hostnames` unset to share the existing dashboard route’s hostname matching. Confirm the route namespace and Gateway reference against the installation. This overlay adds no environment variables.

```sh
cp -R deploy/overlays/gateway deploy/overlays/local/gateway
# Adjust the Gateway reference or namespace if your installation differs.
oc apply --dry-run=server -k deploy/overlays/local/gateway
oc apply -k deploy/overlays/local/gateway
```

Open `/__assistant/enable` on the canonical dashboard origin and sign in normally if prompted. The gateway sets the pilot cookie for eight hours and redirects to the dashboard. Open `/__assistant/disable` on the same origin to clear it and return to the ordinary dashboard. Check login, logout, direct deep links and SPA navigation with and without the cookie. To remove the opt-in route independently of the proxy, run `oc delete -k deploy/overlays/local/gateway`. Then remove the proxy with `oc delete -k deploy/overlays/local` and remove any proxy-specific NetworkPolicy.

If migrating from the former separate-host pilot, applying the new overlay does not remove its existing OpenShift Route. After verifying gateway opt-in, remove that old Route separately with `oc delete route wfnav-ui-proxy -n redhat-ods-applications`, adjusting the namespace if necessary.
