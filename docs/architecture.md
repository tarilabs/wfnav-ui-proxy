# Pilot architecture

The POC uses a Go reverse proxy to inject a floating React chat widget into the OpenShift AI dashboard shell. Both deployment approaches use the same widget and preserve its state across dashboard SPA navigation. The difference is how browser requests reach the proxy and how the pilot preserves the dashboard's authentication and routing.

## Same-host opt-in

```text
Browser → existing RHOAI gateway and sign-in → Go proxy → dashboard service
                        └───────────────────────────────→ module services
```

The [gateway overlay](../deploy/overlays/gateway/kustomization.yaml) adds Enable and Disable links on the canonical dashboard origin. Enable sets an eight-hour, host-only cookie. Disable expires it. The cookie selects the pilot backend, while the existing gateway authenticates the user. More-specific module routes, such as MLflow and Catalog, continue to use the native gateway routing. An ordinary request without the pilot cookie reaches the existing dashboard backend.

**Advantages.** Reuses the existing OAuth callback, session, and gateway routes. There is no second OAuth client or authentication proxy to maintain. Changes to native module routes continue to apply to the pilot.

**Tradeoffs.** Users have to opt in and may need to repeat that after the cookie expires. The pilot adds a route to a shared gateway, so incorrect hostname or match configuration can affect ordinary dashboard traffic. The first header-gated iteration briefly returned HTTP 404 for regular requests because an explicit hostname interfered with the original route's hostname matching. After correcting the match, both paths returned HTTP 200 when authenticated, and the pilot response contained one widget mount while the ordinary response contained zero. The current version uses a cookie instead of a request header.

## Independent hostname and sign-in

```text
Browser → dedicated Route → pilot OAuth proxy → Go proxy → dashboard service
                                     └──────────────────→ module services
```

The [independent overlay](../deploy/overlays/independent/kustomization.yaml) creates a separate Route, OAuth client, Secret, and Deployment. The auth proxy signs the user in through OpenShift and passes the user's token to the dashboard. The Go proxy handles the dashboard shell. The auth proxy routes MLflow and Catalog paths to their services using the path mappings from the native gateway.

**Advantages.** The pilot URL is easy to bookmark and share. Opening it starts the normal OpenShift sign-in flow and always selects the pilot. The separate ingress and Deployment isolate pilot routing failures from the regular dashboard. The existing RHOAI gateway and dashboard configuration were left untouched.

**Tradeoffs.** The pilot owns its OAuth callback, client and cookie secrets, and authentication proxy. It also owns the module path mappings it reproduces. Changes to native routing do not automatically carry over. The pilot exposed several distinct integration issues:

- The OAuth callback returned HTTP 500 until the auth proxy loaded the client secret from the Kubernetes Secret into the OpenShift provider's inline configuration.
- The dashboard shell loaded after sign-in, but Projects returned HTTP 500. The dashboard auth sidecar needs `Authorization`, while the dashboard backend uses `X-Forwarded-Access-Token` for Kubernetes calls as the user. Providing both headers restored HTTP 200.
- Experiments showed an empty list when requests went directly to the dashboard service. The native gateway sends the MLflow API to a separate service. Sending the entire pilot through the native gateway passed CLI-token checks but failed with the pilot's browser OAuth session. The current overlay keeps the direct dashboard connection and explicitly routes MLflow and Catalog. After the change, we observed pilot-originated Experiments requests return HTTP 200 in MLflow logs.

The module routes reflect the tested installation. On another cluster or after an upgrade, verify the service names and path rewrites against the gateway's current HTTPRoutes. Include an actual browser sign-in and project and module checks. A CLI bearer-token check does not exercise the independent browser OAuth flow.

## Recommendation

**Use same-host opt-in for the POC.** It is simpler to operate because it reuses the platform's sign-in and module routing. Keep an ordinary dashboard smoke check alongside the opt-in check whenever changing the pilot HTTPRoute.

**Use the independent hostname when a shareable URL or isolation from the shared gateway justifies the additional ownership.** It is simpler for users to open, but the pilot team has to maintain authentication and retest the routes that the native gateway normally owns. For a broader rollout on a separate hostname, first verify whether the installed platform can provide equivalent sign-in and module routing for that hostname without maintaining a parallel route table.
