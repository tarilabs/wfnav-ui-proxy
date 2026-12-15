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

## OpenShift pilot

Push to the default branch to build `ghcr.io/tarilabs/wfnav-ui-proxy:latest` for AMD64 and ARM64. Set the GHCR package to public for anonymous cluster pulls, or configure an image pull secret.

Find the actual dashboard route and service first. The upstream must be the authenticated dashboard endpoint. If an upstream gateway provides authentication, include that gateway in the request path.

```sh
oc get route,httproute -A | rg 'rh-ai|dashboard'
oc get svc,networkpolicy -n redhat-ods-applications
```

For a service-backed pilot, the example below assumes the authenticated service is `rhods-dashboard:8443` in `redhat-ods-applications`, presents an OpenShift service-serving certificate, and can accept the pilot hostname for authentication. Confirm the namespace and service against the running installation, and replace the example pilot hostname with one under your cluster's ingress domain. If a NetworkPolicy limits dashboard ingress to router namespaces, add pilot-specific ingress from pods labeled `app=wfnav-ui-proxy` to the dashboard UI port. Sharing a namespace alone does not grant access.

```sh
ns=redhat-ods-applications
pilot_host=wfnav-pilot.apps.example.com
upstream="https://rhods-dashboard.${ns}.svc:8443"

oc -n "$ns" create configmap wfnav-pilot-ca
oc -n "$ns" annotate configmap wfnav-pilot-ca service.beta.openshift.io/inject-cabundle=true
oc -n "$ns" create deployment wfnav-ui-proxy --image=ghcr.io/tarilabs/wfnav-ui-proxy:latest --port=8080
oc -n "$ns" set volume deployment/wfnav-ui-proxy --add --name=service-ca \
  --type=configmap --configmap-name=wfnav-pilot-ca --mount-path=/etc/service-ca
oc -n "$ns" set env deployment/wfnav-ui-proxy DASHBOARD_UPSTREAM="$upstream" \
  DASHBOARD_PUBLIC_ORIGIN="https://$pilot_host" SSL_CERT_FILE=/etc/service-ca/service-ca.crt
oc -n "$ns" expose deployment wfnav-ui-proxy --port=8080
oc -n "$ns" create route edge wfnav-ui-proxy --service=wfnav-ui-proxy \
  --hostname="$pilot_host" --insecure-policy=Redirect
oc -n "$ns" rollout status deployment/wfnav-ui-proxy
```

Check login, logout, direct deep links and SPA navigation through the pilot URL. The proxy forwards upstream redirects and cookies unchanged. If sign-in returns to the original dashboard hostname, check the gateway or OAuth client's configured callback and cookie scope before using the pilot hostname. Keep the existing dashboard serving path available. To remove the pilot, delete its Route, Service, Deployment and CA ConfigMap, along with any pilot-specific NetworkPolicy.
