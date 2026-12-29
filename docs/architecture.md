# Pilot architecture

The POC uses a Go reverse proxy to inject a floating React chat widget into the OpenShift AI dashboard shell. The widget preserves its state across dashboard SPA navigation.

The widget shares the OpenShift AI dashboard's desktop scope. Phone-sized layouts are outside the support requirements. Narrow-window checks help catch clipping and overflow on desktop.

## Proxy and widget

The [Go proxy](../main.go) forwards dashboard requests to the required `DASHBOARD_UPSTREAM` origin and serves the bundled widget from `/__assistant/assets/`. It listens on port 8080 by default. `DASHBOARD_PUBLIC_ORIGIN` sets the forwarded host and scheme when configured. Use an upstream distinct from the proxy's public origin to avoid a routing loop.

The [injection handler](../inject.go) inspects successful HTML GET responses for the dashboard's `div#root` and `script#mf-remotes-json` markers. It inserts a separate widget mount and deferred script before `</body>`, unless the mount is already present. Authentication pages, attachments, partial responses and encoded responses are left alone. Inspection is limited to 2 MiB. Larger responses pass through without injection. When modifying HTML, the proxy updates its length and removes stale validators while preserving the dashboard's CSP and other response headers. APIs, redirects, downloads and other nonmatching responses pass through.

The [launcher](../widget/launcher.js) creates a native button in a shadow root. On first hover, focus or activation it loads the [panel module](../widget/index.jsx) and [stylesheet](../widget/widget.css) in parallel. Activation reuses pending or completed downloads. Only after activation and both downloads finish, React replaces the initial button with [Assistant](../widget/Assistant.jsx), including the PatternFly toggle. A failed download leaves the button available for retry. This keeps the launcher, panel, transcript and draft alive during dashboard SPA navigation. A full reload starts a new conversation. The widget mirrors the dashboard's PatternFly theme classes into the shadow tree. Maximize temporarily suppresses background scrolling. Escape restores the floating panel before closing it on a second press.

The [session hook](../widget/session.js) checks the dashboard's same-origin `GET /api/status` when chat opens, when the page regains focus or visibility, and every minute while visible and open. It expects a successful JSON response with `kube.userName` and respects `kube.isAllowed`. Expiry, denied dashboard access and validation failures pause sending. A successful check enables manual retry. A Lightspeed permission denial leaves the dashboard session intact. The gateway and backend remain responsible for authentication and authorization. Local preview skips dashboard checks.

The [browser client](../widget/responses.js) consumes Lightspeed Responses streams. During local preview, the [Node.js server](../scripts/dev-server.mjs) handles `/__assistant/responses`, selects the preview model and obtains the active OpenShift token for each request. In the cluster, the same path reaches the [Go responses handler](../responses.go). The handler accepts a single bearer credential from the gateway and builds a new HTTPS request to the configured LCore origin. It copies only the input and optional previous response ID from the JSON body. It sets the model, streaming, storage and server tool settings itself. Browser cookies and MCP header overrides stay out of this request. Backend HTTP errors retain their status with generic text. Redirects are rejected. Successful SSE events stream directly to the browser.

The [dashboard route mapper](../widget/dashboard.js) reads the location when the user sends a prompt. Its allowlist follows the project sections, pipeline routes, MLflow workspace and model routes in `~/git/odh-dashboard`. It sends a fixed page label and any validated namespace as a reference prefix in the user input. This makes the context part of the stored Lightspeed turn. It never forwards the full URL, arbitrary query parameters, fragments or page contents. Unknown pages explicitly convey that no project was identified. The snapshot is retained for manual retry. Route context is a hint and grants no permissions.

The [tool progress tracker](../widget/progress.js) reconciles output items and MCP or file search lifecycle events per call. It publishes only a display name and state to the transcript. The existing polite live region announces status changes and the final answer. The elapsed waiting time is hidden from assistive technology to avoid repeated announcements. If the stream ends without confirming a running call's outcome, the transcript shows **Status unknown**. Native Lightspeed uses `X-LCS-Merge-Server-Tools: true` to include configured MCP servers and filter their events from the stream. Keep this header for tool availability. Without visible events the widget can report only elapsed waiting time.

The [error formatter](../widget/errors.mjs) extracts bounded messages from known error fields and validation arrays, skipping input fields, markup, URLs and common credential patterns. Both preview and browser use it. Upstream services must still keep sensitive data out of error messages. Session and permission failures have separate guidance.

The [diagnostics modal](../widget/Diagnostics.jsx) renders inside the shadow tree. The header prefers the latest response's model over the preview setting. A server-selected model stays labeled **Lightspeed default** until reported. Diagnostics retain only the latest attempt's status, model, browser timings and reported token count in memory. Timing starts on send and includes connection setup. The modal excludes prompts, answers, raw payloads, credentials and identifiers. Only the automated tests simulate responses.

The stream parser stays in JavaScript. Its small event switch and runtime validation cover the current SSE contract. Revisit TypeScript discriminated unions if future features such as approvals require sharing event shapes across components. Incoming JSON will still need runtime checks.

The [build script](../scripts/build.mjs) uses esbuild to generate `widget.js`, `panel.js` and `panel.css` under `preview/__assistant/assets/` for local development or `assets/` for production. The [multi-stage Dockerfile](../Dockerfile) packages the production assets and Go binary with CA certificates. The preview server and OpenAI JavaScript SDK are development dependencies and stay out of the runtime image. The [README](../README.md) covers local preview, builds and deployment.

### Loading cost

The [asset handler](../assets.go) compresses JavaScript, CSS and SVG on demand when the browser accepts gzip. Range requests and already compressed fonts bypass gzip. The compression handler applies only to widget assets. Dashboard responses and chat streams follow their own paths.

| Production assets | Minified bytes | Go gzip bytes |
| --- | ---: | ---: |
| Initial launcher | 2,598 | 1,319 |
| Panel JavaScript | 1,384,807 | 416,297 |
| Panel CSS | 1,913,096 | 166,606 |

These local measurements exclude fonts, images and API requests. Run `npm run measure` for a build size comparison using Node gzip level 9. Its estimates differ slightly from Go's default compression. The browser tests check that the panel assets load once on interaction and the chat stays closed until activation.

## Preferred: same-host opt-in

```text
Browser → existing RHOAI gateway and sign-in → Go proxy → dashboard service
                                               └───────→ LCore /v1/responses
                        └───────────────────────────────→ module services
```

The [gateway HTTPRoute](../deploy/dashboard/httproute.yaml) handles the Enable and Disable endpoints on the canonical dashboard origin. Enable sets an eight-hour, host-only cookie. Disable expires it. The cookie selects the pilot backend, while the existing gateway authenticates the user. More-specific module routes, such as MLflow and Catalog, continue to use the native gateway routing. An ordinary request without the pilot cookie reaches the existing dashboard backend.

The HTTPRoute remains in `redhat-ods-applications`, an allowed gateway route namespace. A ReferenceGrant in `rhoai-wfnav` allows HTTPRoutes in that namespace to reference the proxy Service. NetworkPolicies allow the gateway pods to reach the proxy and the proxy pods to reach the dashboard and LCore on TCP 8443. These permissions are additive to any existing policies. The proxy uses an OpenShift service-serving certificate. The gateway must supply Authorization for signed-in browser requests. The pilot cookie only selects routing.

**Advantages.** Reuses the existing OAuth callback, session, and gateway routes. There is no second OAuth client or authentication proxy to maintain. Changes to native module routes continue to apply to the pilot.

**Tradeoffs.** Users have to opt in and may need to repeat that after the cookie expires. The pilot adds a route to a shared gateway, so incorrect hostname or match configuration can affect ordinary dashboard traffic. The first header-gated iteration briefly returned HTTP 404 for regular requests because an explicit hostname interfered with the original route's hostname matching. After correcting the match, both paths returned HTTP 200 when authenticated, and the pilot response contained one widget mount while the ordinary response contained zero. The current version uses a cookie instead of a request header.

The [deploy script](../deploy.sh) renders the HTTPRoute, proxy Deployment and Service, and launcher links together. It discovers the public dashboard origin from `ConsoleLink/rhodslink`. Keep an ordinary dashboard smoke check alongside the opt-in check whenever changing the HTTPRoute.

### Gateway TLS verification

The [WFNav DestinationRule](../deploy/gateway/destinationrule.yaml) is local to `openshift-ingress` and selects the data science gateway pods. The full Service name identifies the Istio destination. SNI and the expected certificate DNS name use the shorter `.svc` name on the OpenShift serving certificate. The gateway reads its projected service CA directly. The operator-owned wildcard rule stays unchanged.

After deploying the Service and route, use a compatible `istioctl` and inspect the active outbound cluster on every gateway replica.

```sh
for pod in $(oc -n openshift-ingress get pods \
    -l gateway.networking.k8s.io/gateway-name=data-science-gateway \
    -o jsonpath='{.items[*].metadata.name}'); do
  echo "$pod"
  istioctl proxy-config cluster "$pod" -n openshift-ingress \
    --fqdn wfnav-ui-proxy.rhoai-wfnav.svc.cluster.local --port 8443 -o json
done
```

Confirm the TLS transport socket uses `wfnav-ui-proxy.rhoai-wfnav.svc` for SNI and certificate SAN matching. Check that the validation context references the projected `service-ca.crt` file or its corresponding SDS trust source, with certificate chain verification enabled. Treat missing validation settings or an absent outbound cluster as unresolved. API admission and route acceptance alone do not prove certificate verification. In an isolated staging deployment, confirm that an incorrect expected SAN causes the handshake to fail and restoring the correct name restores connectivity. Recheck after gateway upgrades and CA rotation.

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
