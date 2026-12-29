# Pilot architecture

The POC uses a Go reverse proxy to inject a floating React chat widget into the OpenShift AI dashboard shell. The widget preserves its state across dashboard SPA navigation.

The widget shares the OpenShift AI dashboard's desktop scope. Phone-sized layouts are outside the support requirements. Narrow-window checks help catch clipping and overflow on desktop.

## Proxy and widget

The [Go proxy](../main.go) forwards dashboard requests to the required `DASHBOARD_UPSTREAM` origin and serves the bundled widget from `/__assistant/assets/`. It listens on port 8080 by default. `DASHBOARD_PUBLIC_ORIGIN` sets the forwarded host and scheme when configured. Use an upstream distinct from the proxy's public origin to avoid a routing loop.

The [injection handler](../inject.go) inspects successful HTML GET responses for the dashboard's `div#root` and `script#mf-remotes-json` markers. It inserts a separate widget mount and deferred script before `</body>`, unless the mount is already present. Authentication pages, attachments, partial responses and encoded responses are left alone. Inspection is limited to 2 MiB. Larger responses pass through without injection. When modifying HTML, the proxy updates its length and removes stale validators while preserving the dashboard's CSP and other response headers. APIs, redirects, downloads and other nonmatching responses pass through.

The [widget entry point](../widget/index.jsx) loads PatternFly and [widget styles](../widget/widget.css) in a Shadow DOM, then mounts [Assistant](../widget/Assistant.jsx) in a separate React tree beside the dashboard root. This keeps the launcher, panel, transcript and draft alive during dashboard SPA navigation. A full reload starts a new conversation. The widget mirrors the dashboard's PatternFly theme classes into the shadow tree. Maximize temporarily suppresses background scrolling. Escape restores the floating panel before closing it on a second press.

The [session hook](../widget/session.js) checks the dashboard's same-origin `GET /api/status` when chat opens, when the page regains focus or visibility, and every minute while visible and open. It expects a successful JSON response with `kube.userName` and respects `kube.isAllowed`. Expiry, denied dashboard access and validation failures pause sending. A successful check enables manual retry. A Lightspeed permission denial leaves the dashboard session intact. The gateway and backend remain responsible for authentication and authorization. Local preview skips dashboard checks.

The [browser client](../widget/responses.js) consumes Lightspeed Responses streams. During local preview, the [Node.js server](../scripts/dev-server.mjs) handles `/__assistant/responses`, selects the preview model and obtains the active OpenShift token for each request. In the cluster, the widget calls the authenticated Lightspeed endpoint directly.

The [build script](../scripts/build.mjs) uses esbuild to generate `widget.js` and `widget.css` under `preview/__assistant/assets/` for local development or `assets/` for production. The [multi-stage Dockerfile](../Dockerfile) packages the production assets and Go binary with CA certificates. The preview server and OpenAI JavaScript SDK are development dependencies and stay out of the runtime image. The [README](../README.md) covers local preview, builds and deployment.

## Preferred: same-host opt-in

```text
Browser → existing RHOAI gateway and sign-in → Go proxy → dashboard service
                        └───────────────────────────────→ module services
```

The [gateway HTTPRoute](../deploy/httproute.yaml) handles the Enable and Disable endpoints on the canonical dashboard origin. Enable sets an eight-hour, host-only cookie. Disable expires it. The cookie selects the pilot backend, while the existing gateway authenticates the user. More-specific module routes, such as MLflow and Catalog, continue to use the native gateway routing. An ordinary request without the pilot cookie reaches the existing dashboard backend.

**Advantages.** Reuses the existing OAuth callback, session, and gateway routes. There is no second OAuth client or authentication proxy to maintain. Changes to native module routes continue to apply to the pilot.

**Tradeoffs.** Users have to opt in and may need to repeat that after the cookie expires. The pilot adds a route to a shared gateway, so incorrect hostname or match configuration can affect ordinary dashboard traffic. The first header-gated iteration briefly returned HTTP 404 for regular requests because an explicit hostname interfered with the original route's hostname matching. After correcting the match, both paths returned HTTP 200 when authenticated, and the pilot response contained one widget mount while the ordinary response contained zero. The current version uses a cookie instead of a request header.

The [deploy script](../deploy.sh) renders the HTTPRoute, proxy Deployment and Service, and launcher links together. It discovers the public dashboard origin from `ConsoleLink/rhodslink`. Keep an ordinary dashboard smoke check alongside the opt-in check whenever changing the HTTPRoute.

## Attempted alternative: independent hostname and sign-in

```text
Browser → dedicated Route → pilot OAuth proxy → Go proxy → dashboard service
                                     └──────────────────→ module services
```

The independent overlay created a separate Route, OAuth client, Secret, and Deployment. The auth proxy signed the user in through OpenShift and passed the user's token to the dashboard. The Go proxy handled the dashboard shell. The auth proxy routed MLflow and Catalog paths to their services using the path mappings from the native gateway.

**Advantages.** The pilot URL was easy to bookmark and share. Opening it started the normal OpenShift sign-in flow and always selected the pilot. The separate ingress and Deployment isolated pilot routing failures from the regular dashboard. The existing RHOAI gateway and dashboard configuration were left untouched.

**Tradeoffs.** The pilot owned its OAuth callback, client and cookie secrets, and authentication proxy. It also owned the module path mappings it reproduced. Changes to native routing did not automatically carry over. The pilot exposed several distinct integration issues:

- The OAuth callback returned HTTP 500 until the auth proxy loaded the client secret from the Kubernetes Secret into the OpenShift provider's inline configuration.
- The dashboard shell loaded after sign-in, but Projects returned HTTP 500. The dashboard auth sidecar needs `Authorization`, while the dashboard backend uses `X-Forwarded-Access-Token` for Kubernetes calls as the user. Providing both headers restored HTTP 200.
- Experiments showed an empty list when requests went directly to the dashboard service. The native gateway sends the MLflow API to a separate service. Sending the entire pilot through the native gateway passed CLI-token checks but failed with the pilot's browser OAuth session. The independent overlay kept the direct dashboard connection and explicitly routed MLflow and Catalog. After the change, pilot-originated Experiments requests returned HTTP 200 in MLflow logs.

The module routes reflected the tested installation. On another cluster or after an upgrade, service names and path rewrites would need verification against the gateway's current HTTPRoutes. Verification would also need an actual browser sign-in and project and module checks; a CLI bearer-token check does not exercise the independent browser OAuth flow.

This approach is not currently pursued because of path navigation issues and the need to maintain the gateway's module routes separately. The repository's deployment manifests use the preferred same-host opt-in instead.

## Verification

For changes to the proxy or widget, check the dashboard home page and a direct project link for one launcher, then navigate between pages with the chat open and a draft present. Check close and reopen, maximize and restore, narrow desktop windows, and reload. Confirm unrelated HTML, API responses and redirects pass through without injection.

On OpenShift, also verify the service TLS trust, forwarded origin, login and logout, and navigation with CSP enforced. Check both the opted-in and ordinary dashboard paths when changing the gateway route.
