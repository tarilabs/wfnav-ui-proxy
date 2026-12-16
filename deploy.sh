#!/bin/sh
set -eu

cd "$(dirname "$0")/deploy"
dashboard_url=$(oc get consolelink.console.openshift.io rhodslink -o jsonpath='{.spec.href}')
dashboard_origin=${dashboard_url%/}
dashboard_host=${dashboard_origin#https://}
case "$dashboard_host" in
    ''|*[!a-zA-Z0-9.-]*)
        echo "Expected an HTTPS dashboard origin in ConsoleLink rhodslink" >&2
        exit 1
        ;;
esac
if [ "$dashboard_host" = "$dashboard_origin" ]; then
    echo "Expected an HTTPS dashboard origin in ConsoleLink rhodslink" >&2
    exit 1
fi

tmp=$(mktemp -d)
trap 'rm -f "$tmp/kustomization.yaml" "$tmp/deployment.yaml" "$tmp/service.yaml" "$tmp/service-ca.yaml" "$tmp/httproute.yaml"; rmdir "$tmp"' EXIT
cp deployment.yaml service.yaml service-ca.yaml httproute.yaml "$tmp/"
cat > "$tmp/kustomization.yaml" <<YAML
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: redhat-ods-applications
resources:
  - deployment.yaml
  - service.yaml
  - service-ca.yaml
  - httproute.yaml
configMapGenerator:
  - name: wfnav-ui-proxy-config
    literals:
      - DASHBOARD_UPSTREAM=https://rhods-dashboard.redhat-ods-applications.svc:8443
      - DASHBOARD_PUBLIC_ORIGIN=$dashboard_origin
YAML
oc kustomize "$tmp"

render_console_link() {
    cat <<YAML
---
apiVersion: console.openshift.io/v1
kind: ConsoleLink
metadata:
  name: wfnav-ui-proxy-$1
spec:
  location: ApplicationMenu
  applicationMenu:
    section: "WFNav (experiments)"
  text: "$2"
  href: "${dashboard_origin}/__assistant/$1"
YAML
}

render_console_link enable "Enable WFNav"
render_console_link disable "Disable WFNav"
