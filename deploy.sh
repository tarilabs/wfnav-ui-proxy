#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

origin=$(oc get consolelink.console.openshift.io rhodslink -o jsonpath='{.spec.href}')
origin=${origin%/}
if [[ ! $origin =~ ^https://[a-zA-Z0-9.-]+$ ]]; then
    echo 'Expected an HTTPS dashboard origin in ConsoleLink rhodslink' >&2
    exit 1
fi

compass_icon=$(base64 < preview/compass.svg | tr -d '\r\n')

# Set the origin before Kustomize hashes the ConfigMap.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/deploy"
cp deploy/*.yaml "$tmp/deploy/"
sed "s|DASHBOARD_PUBLIC_ORIGIN=.*|DASHBOARD_PUBLIC_ORIGIN=$origin|" kustomization.yaml > "$tmp/kustomization.yaml"
oc kustomize "$tmp"

for overlay in gateway dashboard; do
    echo '---'
    oc kustomize "deploy/$overlay"
done

for action in enable disable; do
    label=Enable
    if [[ $action == disable ]]; then label=Disable; fi
    cat <<YAML
---
apiVersion: console.openshift.io/v1
kind: ConsoleLink
metadata:
  name: wfnav-ui-proxy-$action
spec:
  location: ApplicationMenu
  applicationMenu:
    section: "WFNav (experiments)"
    imageURL: "data:image/svg+xml;base64,$compass_icon"
  text: "$label WFNav"
  href: "$origin/__assistant/$action"
YAML
done
