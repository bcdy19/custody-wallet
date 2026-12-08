COMPOSE := docker compose -p custody-wallet

.PHONY: up down install migrate api web test check clean contracts scenarios dev-safe dev-token fund-gas send-eth mint price sanctions sepolia-keys api-sepolia web-sepolia

up:
	$(COMPOSE) up -d --wait

down:
	$(COMPOSE) down

install:
	pnpm install

migrate:
	pnpm --filter api migrate

# API on http://127.0.0.1:3100
api: migrate
	pnpm --filter api build
	pnpm --filter api start:prod

# Console on http://127.0.0.1:3101 (proxies /api to the API)
web:
	pnpm --filter web dev

# Unit tests, then e2e tests against the compose Postgres and Anvil (make up first)
test:
	pnpm test

check:
	pnpm --filter api format:check
	pnpm lint
	pnpm typecheck
	pnpm --filter web build

# Fault scenarios against the running Anvil (make up first); reports go to docs/scenarios.
# make scenarios runs all of them, make scenario-<name> one (reorg, kill, owners-direct,
# policy-change, shortfall, concurrent).
scenarios:
	pnpm --filter api build
	node apps/api/dist/scenarios/run.js all

scenario-%:
	pnpm --filter api build
	node apps/api/dist/scenarios/run.js $*

# Removes the containers and the database volume
clean:
	$(COMPOSE) down -v

# Recompiles contracts/ and regenerates apps/api/src/contracts (Docker for TestUSD, npm for Safe)
contracts:
	./scripts/contracts.sh
	./scripts/safe-artifacts.sh

# Development commands against Anvil (the API must be running)
CLI := pnpm --filter api build >/dev/null && node apps/api/dist/cli.js

dev-safe:    # deploys the treasury Safe (2-of-3, Anvil accounts 1-3)
	$(CLI) dev-safe

dev-token:   # deploys TestUSD and registers it; MIN is the sweep minimum in whole tokens
	$(CLI) deploy-token $(or $(MIN),1)

fund-gas:    # sends ETH to the gas wallet and books it
	$(CLI) fund-gas $(or $(ETH),1)

send-eth:    # make send-eth TO=0x... ETH=0.5
	$(CLI) send-eth $(TO) $(ETH)

mint:        # make mint TO=0x... AMOUNT=25
	$(CLI) mint $(TO) $(AMOUNT)

price:       # make price SYMBOL=ETH KRW=5000000
	$(CLI) price $(SYMBOL) $(KRW)

sanctions:   # make sanctions FILE=sdn.csv
	$(CLI) sanctions $(FILE)

# Sepolia: the API on :3110 and the console on :3111, next to the local stack. The master key stays
# encrypted outside the repository; KEYSTORE_PASSWORD comes from the shell, never from arguments.
SEPOLIA_RPC_URL      ?= https://ethereum-sepolia-rpc.publicnode.com
SEPOLIA_KEYSTORE     ?= $(HOME)/.custody-wallet/sepolia-master.json
SEPOLIA_DATABASE_URL ?= postgresql://custody:custody@127.0.0.1:54350/custody_wallet_sepolia

sepolia-keys:  # new encrypted master key; prints the xpub and the gas wallet address
	pnpm --filter api build >/dev/null
	node apps/api/dist/cli.js keys-new '$(SEPOLIA_KEYSTORE)'

api-sepolia:   # make api-sepolia TREASURY_ADDRESS=0x... (the Safe made in Safe{Wallet})
	@test -n "$(TREASURY_ADDRESS)" || { echo "TREASURY_ADDRESS is required"; exit 1; }
	@test -n "$$KEYSTORE_PASSWORD" || { echo "KEYSTORE_PASSWORD is not set in this shell"; exit 1; }
	$(COMPOSE) exec -T postgres createdb -U custody custody_wallet_sepolia 2>/dev/null || true
	DATABASE_URL='$(SEPOLIA_DATABASE_URL)' pnpm --filter api migrate
	pnpm --filter api build
	cd apps/api && DATABASE_URL='$(SEPOLIA_DATABASE_URL)' RPC_URL='$(SEPOLIA_RPC_URL)' PORT=3110 \
		DEPOSIT_XPUB="$$(node -p "require('$(SEPOLIA_KEYSTORE)').xpub")" MASTER_KEYSTORE='$(SEPOLIA_KEYSTORE)' \
		TREASURY_ADDRESS='$(TREASURY_ADDRESS)' CONFIRMATIONS=3 SCAN_INTERVAL_MS=4000 \
		SWEEP_INTERVAL_MS=8000 EXECUTE_INTERVAL_MS=8000 RESEND_AFTER_MS=90000 node dist/main.js

web-sepolia:   # console for the Sepolia API, signing with a browser wallet
	NEXT_PUBLIC_CHAIN_ID=11155111 NEXT_DIST_DIR=.next-sepolia API_URL=http://127.0.0.1:3110 \
		RPC_URL='$(SEPOLIA_RPC_URL)' pnpm --filter web exec next dev -p 3111
