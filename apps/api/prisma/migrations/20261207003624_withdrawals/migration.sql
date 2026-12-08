-- CreateEnum
CREATE TYPE "WalletType" AS ENUM ('vasp', 'self_hosted');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('rejected', 'review', 'queued', 'cancelling', 'cancelled', 'done');

-- CreateEnum
CREATE TYPE "SafeTxKind" AS ENUM ('withdrawal', 'cancel');

-- CreateEnum
CREATE TYPE "SafeTxStatus" AS ENUM ('signing', 'ready', 'sent', 'executed', 'replaced');

-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "krw_price" BIGINT;

-- CreateTable
CREATE TABLE "policy" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "per_tx_limit_krw" BIGINT NOT NULL,
    "daily_limit_krw" BIGINT NOT NULL,
    "travel_rule_krw" BIGINT NOT NULL,
    "cooldown_sec" INTEGER NOT NULL,
    "structuring_window_sec" INTEGER NOT NULL,
    "structuring_count" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withdrawal_addresses" (
    "id" SERIAL NOT NULL,
    "account_id" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "beneficiary_name" TEXT,
    "wallet_type" "WalletType",
    "vasp_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "withdrawal_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sanctioned_addresses" (
    "address" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sanctioned_addresses_pkey" PRIMARY KEY ("address")
);

-- CreateTable
CREATE TABLE "withdrawals" (
    "id" SERIAL NOT NULL,
    "account_id" INTEGER NOT NULL,
    "request_id" TEXT NOT NULL,
    "asset_id" INTEGER NOT NULL,
    "to_address" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "krw_price" BIGINT,
    "krw_value" BIGINT,
    "status" "WithdrawalStatus" NOT NULL,
    "checks" JSONB NOT NULL,
    "travel_rule" JSONB,
    "policy_version" INTEGER NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "safe_nonces" (
    "safe" TEXT NOT NULL,
    "next_nonce" INTEGER NOT NULL,

    CONSTRAINT "safe_nonces_pkey" PRIMARY KEY ("safe")
);

-- CreateTable
CREATE TABLE "safe_txs" (
    "id" SERIAL NOT NULL,
    "safe" TEXT NOT NULL,
    "nonce" INTEGER NOT NULL,
    "kind" "SafeTxKind" NOT NULL,
    "withdrawal_id" INTEGER,
    "to" TEXT NOT NULL,
    "value" DECIMAL(78,0) NOT NULL,
    "data" TEXT NOT NULL,
    "safe_tx_hash" TEXT NOT NULL,
    "status" "SafeTxStatus" NOT NULL,
    "from_block" BIGINT NOT NULL,
    "exec_tx" TEXT,
    "exec_raw" TEXT,
    "last_sent_at" TIMESTAMP(3),
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "safe_txs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "safe_signatures" (
    "id" SERIAL NOT NULL,
    "safe_tx_id" INTEGER NOT NULL,
    "signer" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "safe_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "withdrawal_addresses_account_id_idx" ON "withdrawal_addresses"("account_id");

-- CreateIndex
CREATE INDEX "withdrawals_account_id_created_at_idx" ON "withdrawals"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "withdrawals_status_idx" ON "withdrawals"("status");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_account_id_request_id_key" ON "withdrawals"("account_id", "request_id");

-- CreateIndex
CREATE UNIQUE INDEX "safe_txs_safe_tx_hash_key" ON "safe_txs"("safe_tx_hash");

-- CreateIndex
CREATE INDEX "safe_txs_safe_nonce_idx" ON "safe_txs"("safe", "nonce");

-- CreateIndex
CREATE INDEX "safe_txs_status_idx" ON "safe_txs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "safe_signatures_safe_tx_id_signer_key" ON "safe_signatures"("safe_tx_id", "signer");

-- AddForeignKey
ALTER TABLE "withdrawal_addresses" ADD CONSTRAINT "withdrawal_addresses_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "safe_txs" ADD CONSTRAINT "safe_txs_withdrawal_id_fkey" FOREIGN KEY ("withdrawal_id") REFERENCES "withdrawals"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "safe_signatures" ADD CONSTRAINT "safe_signatures_safe_tx_id_fkey" FOREIGN KEY ("safe_tx_id") REFERENCES "safe_txs"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- One policy row, seeded with defaults. The Travel Rule threshold is 1,000,000 won (특정금융정보법).
ALTER TABLE "policy" ADD CONSTRAINT "policy_single_row" CHECK (id = 1);
ALTER TABLE "policy" ADD CONSTRAINT "policy_positive" CHECK (
  per_tx_limit_krw > 0 AND daily_limit_krw > 0 AND travel_rule_krw > 0 AND cooldown_sec >= 0
  AND structuring_window_sec > 0 AND structuring_count >= 2);
INSERT INTO "policy" (id, per_tx_limit_krw, daily_limit_krw, travel_rule_krw, cooldown_sec,
  structuring_window_sec, structuring_count)
VALUES (1, 10000000, 30000000, 1000000, 86400, 86400, 3);

ALTER TABLE "assets" ADD CONSTRAINT "assets_krw_price_positive" CHECK (krw_price IS NULL OR krw_price > 0);

ALTER TABLE "withdrawal_addresses" ADD CONSTRAINT "withdrawal_addresses_address_format"
  CHECK (address ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "withdrawal_addresses" ADD CONSTRAINT "withdrawal_addresses_vasp_name"
  CHECK (wallet_type IS DISTINCT FROM 'vasp' OR vasp_name IS NOT NULL);
CREATE UNIQUE INDEX "withdrawal_addresses_active_key" ON "withdrawal_addresses" (account_id, address)
  WHERE removed_at IS NULL;

ALTER TABLE "sanctioned_addresses" ADD CONSTRAINT "sanctioned_addresses_address_format"
  CHECK (address ~ '^0x[0-9a-f]{40}$');

ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_amount_positive" CHECK (amount > 0);
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_to_address_format"
  CHECK (to_address ~ '^0x[0-9a-f]{40}$');

-- A nonce belongs to at most one live transaction, and a withdrawal to at most one live transaction
-- of each kind.
CREATE UNIQUE INDEX "safe_txs_live_nonce_key" ON "safe_txs" (safe, nonce) WHERE status <> 'replaced';
CREATE UNIQUE INDEX "safe_txs_live_withdrawal_key" ON "safe_txs" (withdrawal_id, kind)
  WHERE status <> 'replaced';
ALTER TABLE "safe_txs" ADD CONSTRAINT "safe_txs_nonce_nonnegative" CHECK (nonce >= 0);
ALTER TABLE "safe_txs" ADD CONSTRAINT "safe_txs_value_nonnegative" CHECK (value >= 0);
ALTER TABLE "safe_signatures" ADD CONSTRAINT "safe_signatures_signer_format"
  CHECK (signer ~ '^0x[0-9a-f]{40}$');
