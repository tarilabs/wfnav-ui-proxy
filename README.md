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
