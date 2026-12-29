.DEFAULT_GOAL := help
.PHONY: help render dry-run deploy

proxy := oc -n rhoai-wfnav
deployment := deployment/wfnav-ui-proxy
generation := $(proxy) get $(deployment) --ignore-not-found -o jsonpath='{.metadata.generation}'

help:
	@echo 'make render | dry-run | deploy'

render:
	@./deploy.sh

# Finish rendering before submitting any resources to the cluster.
dry-run:
	@set -e; manifest=$$(./deploy.sh); \
		printf '%s\n' "$$manifest" | oc apply --dry-run=server -f -

# With :latest, an unchanged Deployment needs a fresh pod to pull the image.
deploy:
	@set -e; manifest=$$(./deploy.sh); \
		before=$$($(generation)); \
		printf '%s\n' "$$manifest" | oc apply -f -; \
		after=$$($(generation)); \
		if [ "$$before" = "$$after" ]; then \
			$(proxy) rollout restart $(deployment); \
		fi
	$(proxy) rollout status $(deployment) --timeout=10m
