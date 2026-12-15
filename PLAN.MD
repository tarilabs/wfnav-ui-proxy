# Dashboard chat proxy POC

Put a small Go reverse proxy in front of a running ODH Dashboard and serve a bundled React chat widget from the same origin. The dashboard stays the top-level document and both reference repositories can be used as-is. Start against the local dashboard, then try a separate OpenShift pilot hostname once its authentication path is known.

## Reference implementation

- Follow the reverse-proxy design in [CHATBOT.md](/Users/mmortari/git/odh-dashboard/CHATBOT.md). The [dashboard HTML template](/Users/mmortari/git/odh-dashboard/frontend/src/index.html:79) defines the host root, the [React bootstrap](/Users/mmortari/git/odh-dashboard/frontend/src/bootstrap.tsx) owns it, and the [SPA document handler](/Users/mmortari/git/odh-dashboard/backend/src/routes/root.ts) renders the shell. Mount the widget as a sibling so dashboard route changes leave its React state intact. Preserve the shell's [CSP and nonce](/Users/mmortari/git/odh-dashboard/docs/content-security-policy.md).
- Follow the [PatternFly ChatPanel in wfnav-ui](/Users/mmortari/git/wfnav-ui/src/components/ChatPanel.tsx:194) for the chat layout and display modes, and its [floating panel styles](/Users/mmortari/git/wfnav-ui/src/styles.css:556) for viewport positioning. Use the reference project's [PatternFly dependency versions](/Users/mmortari/git/wfnav-ui/package.json) as the starting point.

## Proxy

- Use one Go binary with `net/http/httputil.ReverseProxy`, a required `DASHBOARD_UPSTREAM` origin, and a listener on port 8080 by default. Serve the embedded widget bundle and stylesheet under `/__assistant/assets/`. Forward other requests to the dashboard using the standard reverse proxy, with trusted forwarded host and scheme configured for the pilot ingress.
- Use `ModifyResponse` to inspect full, successful HTML GET responses. Skip HEAD, attachments, ranges, upgrades and known authentication paths. Require the dashboard's `div#root` and `script#mf-remotes-json` markers, confirm them against the built shell, and insert an independent mount point and deferred script before `</body>`. Use root-relative asset URLs so direct deep links load the same widget. Skip shells that already contain the mount point.
- Request identity encoding for document candidates and skip bodies still encoded. Bound the inspection and replay the buffered prefix plus the unread body if the limit is exceeded. On injection, update the length and remove stale entity validators while preserving CSP, its nonce, cache policy and cookies. Let APIs, federation assets, redirects, downloads, WebSockets and streams take the standard proxy path.
- Keep cluster routing a pilot check. Verify the actual TLS trust chain, forwarded origin, OAuth callback and cookie behavior for the chosen hostname. Use a distinct upstream origin to avoid loops. Keep the existing dashboard route available during the pilot.

## Chat widget

- Use one React component with `@patternfly/chatbot`. Use `ChatbotToggle` for the fixed lower-right launcher and `Chatbot` with its header, content and footer for the panel. Use `MessageBox`, `Message` and `MessageBar` for the transcript and composer. Switch between PatternFly's default and fullscreen display modes for maximize and restore. Bundle the widget's React and PatternFly dependencies with esbuild, and load the widget stylesheet inside a Shadow DOM attached to the injected mount point. Keep custom CSS to positioning and narrow-screen adjustments.
- Place the widget's React root next to the dashboard's root. Store the open state, display mode, draft and transcript in React state. SPA navigation and closing or reopening the panel preserve the conversation. A full document load starts a new chat.
- Append the user's message and the exact reply “I cannot do that yet.” on each nonblank submit. Keep the mock in the browser. Give the composer a label, announce new replies, focus the composer on open and return focus to the launcher on close or Escape.
- Defer a chat API, workload integration, reload persistence and support for dashboard elements that enter browser fullscreen. The widget's maximize button fills the viewport through CSS.

## Build and publish

- Keep the project to a Go entry point, a JSX entry point and stylesheet, the build and dependency files, and a short run guide. Use a multi-stage Dockerfile to build the widget, embed the assets and package the Go binary in a small runtime image with CA certificates.
- Add a GitHub Actions workflow that builds on pull requests and publishes on pushes to the default branch and version tags. Use Buildx to publish one multi-platform image to `ghcr.io/<owner>/<repo>` for `linux/amd64` and `linux/arm64`, with registry write permission on the publishing job. Once the repository exists on GitHub, verify package visibility for anonymous pulls and inspect the published manifest for both platforms.

## Demo checks

1. Run the proxy against a local dashboard and load Home and a direct project URL. Check for one launcher and confirm that the dashboard renders and navigates normally.
2. Send a message, leave an unsent draft, and navigate through several dashboard pages with the panel open. Verify that its open state, draft and transcript survive. Close and reopen it, maximize and restore it, and repeat at a narrow viewport. Reload to confirm that a new document starts a fresh chat.
3. Verify that unrelated HTML, API responses and redirects pass through without injection. In the OpenShift pilot, repeat the browser checks with CSP enforced and verify login, deep links, logout and access through the existing dashboard route.
