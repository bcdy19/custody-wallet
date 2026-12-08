-- CreateEnum
CREATE TYPE "SweepStatus" AS ENUM ('topup_sent', 'sweep_sent', 'done', 'failed');

-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "sweep_min" DECIMAL(78,0) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "sweeps" (
    "id" SERIAL NOT NULL,
    "deposit_address_id" INTEGER NOT NULL,
    "asset_id" INTEGER NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "status" "SweepStatus" NOT NULL,
    "topup_tx" TEXT,
    "topup_raw" TEXT,
    "sweep_tx" TEXT,
    "sweep_raw" TEXT,
    "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sweeps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_leases" (
    "name" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "worker_leases_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE INDEX "sweeps_status_idx" ON "sweeps"("status");

-- AddForeignKey
ALTER TABLE "sweeps" ADD CONSTRAINT "sweeps_deposit_address_id_fkey" FOREIGN KEY ("deposit_address_id") REFERENCES "deposit_addresses"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "sweeps" ADD CONSTRAINT "sweeps_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- One open sweep per deposit address: its transactions share the address nonce.
CREATE UNIQUE INDEX "sweeps_one_open_per_address" ON "sweeps" ("deposit_address_id") WHERE status IN ('topup_sent', 'sweep_sent');
ALTER TABLE "sweeps" ADD CONSTRAINT "sweeps_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "assets" ADD CONSTRAINT "assets_sweep_min" CHECK ("sweep_min" >= 0);
-- Leave at least 0.01 ETH before an ETH sweep is worth its gas.
UPDATE "assets" SET "sweep_min" = 10000000000000000 WHERE "contract" IS NULL;
