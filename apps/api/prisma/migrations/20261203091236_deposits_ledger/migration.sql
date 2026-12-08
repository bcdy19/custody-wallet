-- CreateEnum
CREATE TYPE "DepositStatus" AS ENUM ('pending', 'confirmed', 'reorged', 'reversed');

-- CreateTable
CREATE TABLE "assets" (
    "id" SERIAL NOT NULL,
    "symbol" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "contract" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanned_blocks" (
    "number" BIGINT NOT NULL,
    "hash" TEXT NOT NULL,
    "parent_hash" TEXT NOT NULL,
    "scanned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scanned_blocks_pkey" PRIMARY KEY ("number")
);

-- CreateTable
CREATE TABLE "deposits" (
    "id" SERIAL NOT NULL,
    "asset_id" INTEGER NOT NULL,
    "deposit_address_id" INTEGER NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "log_index" INTEGER NOT NULL,
    "block_number" BIGINT NOT NULL,
    "block_hash" TEXT NOT NULL,
    "from_address" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "status" "DepositStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journals" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" SERIAL NOT NULL,
    "journal_id" INTEGER NOT NULL,
    "account" TEXT NOT NULL,
    "asset_id" INTEGER NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assets_contract_key" ON "assets"("contract");

-- CreateIndex
CREATE UNIQUE INDEX "scanned_blocks_hash_key" ON "scanned_blocks"("hash");

-- CreateIndex
CREATE INDEX "deposits_status_block_number_idx" ON "deposits"("status", "block_number");

-- CreateIndex
CREATE INDEX "deposits_deposit_address_id_idx" ON "deposits"("deposit_address_id");

-- CreateIndex
CREATE UNIQUE INDEX "deposits_block_hash_tx_hash_log_index_key" ON "deposits"("block_hash", "tx_hash", "log_index");

-- CreateIndex
CREATE UNIQUE INDEX "journals_kind_ref_key" ON "journals"("kind", "ref");

-- CreateIndex
CREATE INDEX "ledger_entries_account_asset_id_idx" ON "ledger_entries"("account", "asset_id");

-- CreateIndex
CREATE INDEX "ledger_entries_journal_id_idx" ON "ledger_entries"("journal_id");

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "journals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Native ETH is always an asset; only one asset may have no contract.
CREATE UNIQUE INDEX "assets_one_native" ON "assets" ((contract IS NULL)) WHERE contract IS NULL;
ALTER TABLE "assets" ADD CONSTRAINT "assets_contract_format" CHECK ("contract" ~ '^0x[0-9a-f]{40}$');
INSERT INTO "assets" ("symbol", "decimals", "contract") VALUES ('ETH', 18, NULL);

ALTER TABLE "deposits" ADD CONSTRAINT "deposits_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id");
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_deposit_address_id_fkey" FOREIGN KEY ("deposit_address_id") REFERENCES "deposit_addresses"("id");
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id");
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_amount_nonzero" CHECK ("amount" <> 0);

-- Every journal balances per asset. Checked at commit, after all of its entries are in.
CREATE FUNCTION ledger_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bad record;
BEGIN
  SELECT asset_id, sum(amount) AS total INTO bad
  FROM ledger_entries WHERE journal_id = NEW.journal_id
  GROUP BY asset_id HAVING sum(amount) <> 0 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'journal % does not balance for asset % (sum %)', NEW.journal_id, bad.asset_id, bad.total;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_journal_balanced();

-- Posted entries and journals are never changed; a correction is a new journal.
CREATE FUNCTION ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;

CREATE TRIGGER ledger_entries_immutable BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER journals_immutable BEFORE UPDATE OR DELETE ON journals
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
