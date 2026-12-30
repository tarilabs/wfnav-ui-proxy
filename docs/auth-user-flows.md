# WFNav auth and user flows

Same dashboard origin, OpenShift OAuth, signed-in user, WFNav pilot deployment.

Clicking Enable selects a route.
The Gateway role is suppling the user token.
Lightspeed Core Stack (LCS) checks chat access, perform agentic actions.

| Action | Result |
| --- | --- |
| Enable WFNav | Gateway sets a cookie. Go injects the widget into the next dashboard page. |
| Click a left-nav link | Dashboard changes view. Widget stays mounted. |
| Open chat | Widget checks dashboard access. |
| Send | Go calls `wfnav-lcore` as the user. |

## 1. Enable WFNav

[deploy.sh](../deploy.sh) reads the dashboard origin from `ConsoleLink/rhodslink` and creates two application links. The [dashboard launcher][launcher] reads [`/api/console-links`][links]. **Nine dots → WFNav (experiments) → Enable WFNav** follows a regular URL.

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant P as Go proxy
    participant D as Dashboard service
    B->>G: GET /__assistant/enable
    G-->>B: 302 Location / + Set-Cookie
    B->>G: GET / with session and pilot cookies
    G->>P: GET / with user headers
    P->>D: GET / with user headers
    D-->>P: Dashboard HTML
    P->>P: Add assistant-root and module script
    P-->>G: Modified HTML
    G-->>B: Dashboard and widget mount
    B->>G: GET /__assistant/assets/widget.js
    G->>P: Fetch bundled launcher
    P-->>G: JavaScript
    G-->>B: Run launcher in a separate shadow root
```

[WFNav HTTPRoute](../deploy/dashboard/httproute.yaml) · enable filter

```yaml
- name: Set-Cookie
  value: __Host-wfnav-pilot=enabled; Path=/; Max-Age=28800; Secure; HttpOnly; SameSite=Lax
```

- **Pilot cookie** — host-only, eight hours, shared across tabs. Grants no permissions.
- **Disable** — `/__assistant/disable` expires the cookie and redirects to `/`. Reload existing tabs to replace their loaded UI.
- **[Injection](../inject.go)** — matching HTML shell only (`#root` and `#mf-remotes-json`). The [widget](../widget/launcher.js) runs in the browser. [Go](../main.go) serves its assets and proxies dashboard traffic. LCS receives nothing yet.

### 1.1 HTTPRoute precedence

Both HTTPRoutes attach to the HTTPS listener on `openshift-ingress/data-science-gateway`. The [RHOAI overlay][overlay] replaces the [base route][base] placeholder `gateway-name` with [`data-science-gateway`][params].

**RHOAI** · rendered `rhods-dashboard` rule

```yaml
- matches:
    - path:
        type: PathPrefix
        value: /
  backendRefs:
    - name: rhods-dashboard
      port: 8443
```

**WFNav** · [`wfnav-ui-proxy-opt-in` rule](../deploy/dashboard/httproute.yaml)

```yaml
- matches:
    - path:
        type: PathPrefix
        value: /
      headers:
        - type: RegularExpression
          name: Cookie
          value: '(^|.*;[ ]*)__Host-wfnav-pilot=enabled(;.*|$)'
  backendRefs:
    - name: wfnav-ui-proxy
      namespace: rhoai-wfnav
      port: 8443
```

The [Gateway API precedence rules][precedence] apply across matching HTTPRoutes. With equal hostname specificity, the first difference wins.

```http
GET /projects HTTP/1.1
Host: dashboard.example.com
Cookie: other=value; __Host-wfnav-pilot=enabled
```

| Priority | Criterion | RHOAI | WFNav |
| --- | --- | --- | --- |
| 1 | Exact path | No | No |
| 2 | Longest path prefix | `/` | `/` |
| 3 | Method specified | No | No |
| **4** | **Most header matches** | **0** | **1 — wins** |

The regex matches one `Cookie` header, regardless of cookie count. Without `__Host-wfnav-pilot=enabled`, the WFNav prefix rule drops out. The Gateway forwards directly to the dashboard.

Remaining tie-breakers across routes, in order — most query parameter matches, oldest HTTPRoute, alphabetical `namespace/name`.

| Request | Pilot cookie | Winner |
| --- | --- | --- |
| `/`, `/projects`, `/api/status` | Absent | Dashboard |
| `/`, `/projects`, `/api/status` | Enabled | Go proxy → dashboard |
| `/__assistant/responses` (POST) | Enabled | Go proxy → LCS |
| `/__assistant/enable`, `/__assistant/disable` | Either | Gateway redirect (exact path) |
| `/mlflow/example` | Either | Module if a dedicated `/mlflow` prefix exists (longer prefix) |

Assumes both routes are accepted and the Gateway supports regex header matches.

## 2. Where the token comes from

The [OpenShift ingress Route][ingress] re-encrypts traffic to `data-science-gateway`. Each authenticated backend request uses the existing dashboard session.

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant A as kube-auth-proxy
    participant P as Go proxy
    participant D as Dashboard service
    B->>G: Request with session and pilot cookies
    G->>A: External auth check with cookies
    A-->>G: X-Auth-Request-Access-Token = T
    G->>G: Strip OAuth proxy cookies, set user headers
    G->>P: Authorization: Bearer T
    Note over G,P: Same request also carries X-Forwarded-Access-Token: T
    opt Dashboard request
        P->>D: Preserve user headers and original path
    end
```

`T` = user's OpenShift access token. The [OAuth deployment][oauth] enables token forwarding. The [Gateway filter][filter] sets both headers. The pilot cookie cannot renew an expired login.

| Hop | Credential |
| --- | --- |
| Browser → Gateway | Browser sends cookies automatically. Widget JS never reads or sets `T`. |
| Go → dashboard | Normal reverse proxy. [Dashboard user lookup][user] can read `X-Forwarded-Access-Token: T`. |
| Go → LCS | Fresh HTTPS request. Only `Authorization: Bearer T` carries identity. No browser cookies or client MCP headers. |
| LCS → Kubernetes | LCS service account submits reviews for `T` and its user. |
| LCS → [RHOAI MCP][mcp] | `Authorization: Bearer T` for tool access under user RBAC. |
| LCS → model provider | Separate `ENMAAS_API_KEY` from a Secret. |

### 2.1 One browser origin, two internal Services

**The Gateway selects Go using the pilot cookie. Go selects the destination using the request path and method.** The browser sends both requests to the dashboard host.

[Kustomize](../kustomization.yaml) generates a ConfigMap. The [Go deployment](../deploy/deployment.yaml) loads these values as environment variables.

```yaml
- DASHBOARD_PUBLIC_ORIGIN=https://dashboard.example.com
- DASHBOARD_UPSTREAM=https://rhods-dashboard.redhat-ods-applications.svc:8443
- LCORE_ORIGIN=https://wfnav-lcore.rhoai-wfnav.svc:8443
```

- **`DASHBOARD_PUBLIC_ORIGIN`** — browser-facing scheme and host. [deploy.sh](../deploy.sh) substitutes the origin from `ConsoleLink/rhodslink`. Go uses it for the dashboard's `X-Forwarded-Host` and `X-Forwarded-Proto` and checks the chat POST's `Origin` against it.
- **`DASHBOARD_UPSTREAM` and `LCORE_ORIGIN`** — internal HTTPS addresses in the form `<service>.<namespace>.svc:8443`. Go connects directly to each Kubernetes Service. Neither call goes back through the public Gateway.

Click [Learning resources][learning-nav] in the left nav. React Router changes the URL to `/learning-resources` without reloading the shell. The [page][learning-page] then [fetches its data][docs-api] with `GET /api/docs`.

| | Left nav · Learning resources | Chat · [Send](../responses.go) |
| --- | --- | --- |
| Browser → Gateway | `GET https://dashboard.example.com/api/docs` | `POST https://dashboard.example.com/__assistant/responses` |
| Gateway → Go | `GET /api/docs` | `POST /__assistant/responses` |
| Go → Service | `GET $DASHBOARD_UPSTREAM/api/docs` | `POST $LCORE_ORIGIN/v1/responses` |
| User identity | Preserves both Gateway token headers | Copies only `Authorization: Bearer T` into a new request |
| Response via Go and Gateway | Learning resources (JSON) | LCS event stream |

The [Go proxy](../main.go) forwards `/api/docs` to the dashboard unchanged. **The chat POST bypasses the dashboard service.** Each request gets its user token from the Gateway independently.

## 3. Dashboard left navigation

```mermaid
sequenceDiagram
    participant D as Dashboard UI
    participant G as Gateway
    participant P as Go proxy
    participant S as Dashboard service
    participant M as Module service
    D->>D: React Router updates URL and view
    opt Learning resources page loads
        D->>G: GET /api/docs
        G->>P: Pilot cookie matches /
        P->>S: GET /api/docs
    end
    opt Page needs a separately routed module
        D->>G: Module asset or API request
        G->>M: More specific route wins
    end
```

- **[Internal link][nav]** — same document. No HTML reinjection or LCS call. Chat, draft and response ID survive.
- **Network requests** — Gateway matches each URL independently. A dedicated module prefix takes precedence over the pilot `/` match. The page URL alone does not select the API backend.
- **Reload or direct link** — new document. With the cookie, Go injects again. Chat starts empty.
- **Next Send** — [route mapper](../widget/dashboard.js) reads the URL at send time. `/projects/demo/workbenches` → `Workbenches · Project demo`. Only the label and validated project hint enter the prompt. Retry reuses the original snapshot.

## 4. Open chat and send

**Hover or focus** preloads the panel JS and CSS. **Open** mounts React and starts [session checks](../widget/session.js). **Send** starts a separate request.

```mermaid
sequenceDiagram
    participant W as Widget
    participant G as Gateway
    participant P as Go proxy
    participant D as Dashboard
    participant L as LCS
    participant K as Kubernetes
    W->>G: GET /api/status
    G->>P: Forward with user headers
    P->>D: GET /api/status
    D-->>P: kube.userName and kube.isAllowed
    P-->>G: Status JSON
    G-->>W: Enable Send if valid
    Note over W,G: User clicks Send
    W->>G: POST /__assistant/responses with cookies
    G->>P: JSON + Bearer T
    P->>L: POST /v1/responses with Bearer T
    L->>K: TokenReview for T
    K-->>L: User and groups
    L->>K: SubjectAccessReview for GET /ls-access
    K-->>L: Allow or deny
    alt Allowed
        L->>L: Run model and optional MCP tools
        L-->>P: Server-sent events
        P-->>G: Flush stream
        G-->>W: Render reply and retain response ID
    else Denied
        L-->>P: 403
        P-->>G: 403
        G-->>W: Chat access denied
    end
```

- **[Dashboard status][status]** — requires a username and `isAllowed !== false`. Recheck on focus, visibility return and every minute while open and visible. Failed checks pause sending.
- **[Send](../widget/Assistant.jsx)** — [browser](../widget/responses.js) posts JSON. [Go](../responses.go) requires one bearer credential, exact dashboard Origin and JSON. It keeps `input` and optional `previous_response_id`, fixes the model, sets `stream` and `store` to true and adds `X-LCS-Merge-Server-Tools: true`.
- **[LCS auth][auth]** — [RBAC][rbac] grants review rights to the LCS service account and `get` on the virtual path `/ls-access` to `wfnav-lcore-users`. A valid dashboard session can still yield a chat 403. Tool permissions remain separate.
- **Follow-up** — LCS loads stored steps by response ID. Each turn still requires a bearer token.

[LCS Deployment][deployment] · activates Kubernetes auth and [MCP token forwarding][headers] in the [stack config][stack]

```yaml
- name: LCORE_AUTH_ENABLED
  value: "true"
- name: LCORE_AUTH_MODULE
  value: k8s
- name: LCORE_MCP_AUTH
  value: kubernetes
```

[launcher]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/app/AppLauncher.tsx
[links]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/services/consoleLinksService.ts
[base]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/manifests/base/httproute.yaml
[overlay]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/manifests/rhoai/kustomization.yaml#L142-L151
[params]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/manifests/rhoai/params.env#L4
[precedence]: https://github.com/kubernetes-sigs/gateway-api/blob/main/apis/v1/httproute_types.go#L183-L205
[nav]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/app/navigation/NavItemHref.tsx
[learning-nav]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/plugins/extensions/navigation.ts#L180-L189
[learning-page]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/pages/learningCenter/LearningCenter.tsx
[docs-api]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/frontend/src/services/docsService.ts
[user]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/backend/src/utils/userUtils.ts
[status]: https://github.com/opendatahub-io/odh-dashboard/blob/f6474ded6658d0de89d9c20c13a3e30868d20dbb/backend/src/routes/api/status/statusUtils.ts
[ingress]: https://github.com/opendatahub-io/opendatahub-operator/blob/533b876c2268b8d446a6856643b3eb968df7610b/internal/controller/services/gateway/resources/gateway-ocp-route.tmpl.yaml
[oauth]: https://github.com/opendatahub-io/opendatahub-operator/blob/533b876c2268b8d446a6856643b3eb968df7610b/internal/controller/services/gateway/resources/kube-auth-proxy-oauth-deployment.tmpl.yaml
[filter]: https://github.com/opendatahub-io/opendatahub-operator/blob/533b876c2268b8d446a6856643b3eb968df7610b/internal/controller/services/gateway/resources/envoyfilter-authn.tmpl.yaml
[deployment]: https://github.com/tarilabs/wfnav-lcore/blob/0ecbbda85a91a09814f8cbe95a1b2e100c4b7e51/deploy/deployment.yaml
[rbac]: https://github.com/tarilabs/wfnav-lcore/blob/0ecbbda85a91a09814f8cbe95a1b2e100c4b7e51/deploy/rbac/access.yaml
[stack]: https://github.com/tarilabs/wfnav-lcore/blob/0ecbbda85a91a09814f8cbe95a1b2e100c4b7e51/lightspeed-stack.yaml
[auth]: https://github.com/lightspeed-core/lightspeed-stack/blob/d032746d365192bd1205a7fe94b7e68b65470913/src/authentication/k8s.py
[headers]: https://github.com/lightspeed-core/lightspeed-stack/blob/d032746d365192bd1205a7fe94b7e68b65470913/src/utils/mcp/mcp_headers.py
[mcp]: https://github.com/opendatahub-io/rhoai-mcp/blob/46cbc9e98afaaeec75c0e37709732f554adb19a9/src/rhoai_mcp/clients/base.py
