.PHONY: local prove build test-cedar test-control test-agent test-proxy test-infra synth proxy-docker clean

NODE ?= node
NPM ?= npm
PYTHON ?= python3

local:
	$(NODE) scripts/local.mjs

prove:
	$(NODE) scripts/prove.mjs

build:
	$(NPM) --prefix control-plane run build
	$(NPM) --prefix web run build
	$(NPM) --prefix infra run build

test-control:
	$(NPM) --prefix control-plane test

test-agent:
	cd agent && $(PYTHON) -m pytest -q

test-proxy:
	cd proxy && go test -race -v ./...

test-infra:
	$(NPM) --prefix infra test

synth:
	$(NPM) --prefix infra run synth

proxy-docker:
	docker build -t frostlock-proxy:local ./proxy

clean:
	rm -rf control-plane/dist web/dist infra/cdk.out infra/dist .frostlock-data
