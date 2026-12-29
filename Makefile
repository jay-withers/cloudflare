TF_DIR := terraform
WORKER_DIR := $(TF_DIR)/workers/health-failover
ENV ?= dev

.DEFAULT_GOAL := help

.PHONY: help install lint lint-node typecheck init fmt validate test test-node test-terraform plan inventory

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## Install mise tools, pre-commit hooks and the Worker's packages (run once after cloning)
	mise install
	pre-commit install
	pre-commit install --hook-type commit-msg
	npm --prefix $(WORKER_DIR) ci --ignore-scripts

lint: ## Run all pre-commit hooks against every file
	pre-commit run --all-files

lint-node: ## ESLint and Prettier over the Worker, as ci-node runs them
	npm --prefix $(WORKER_DIR) run lint
	npm --prefix $(WORKER_DIR) run format:check

typecheck: ## Type-check the Worker with tsc
	npm --prefix $(WORKER_DIR) run typecheck

init: ## terraform init against ENV's backend (needs az login)
	terraform -chdir=$(TF_DIR) init -reconfigure -backend-config=backends/$(ENV).hcl

fmt: ## terraform fmt -recursive
	terraform -chdir=$(TF_DIR) fmt -recursive

validate: ## terraform init (no backend) + validate
	terraform -chdir=$(TF_DIR) init -backend=false -input=false
	terraform -chdir=$(TF_DIR) validate

test: test-node test-terraform ## Run both test suites (no credentials, no network)

test-node: ## The Worker's tests, in workerd
	npm --prefix $(WORKER_DIR) test

test-terraform: ## terraform test (mocked provider)
	terraform -chdir=$(TF_DIR) init -backend=false -input=false
	terraform -chdir=$(TF_DIR) test

plan: init ## terraform plan (ENV=dev; CLOUDFLARE_API_TOKEN from .env)
	@set -a; [ -f .env ] && . ./.env; set +a; \
		terraform -chdir=$(TF_DIR) plan -var-file=environments/$(ENV).tfvars

inventory: ## List every record in the zone as Cloudflare has it (CLOUDFLARE_API_TOKEN from .env)
	@scripts/inventory.sh
