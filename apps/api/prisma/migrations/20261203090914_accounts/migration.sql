-- CreateTable
CREATE TABLE "hd_root" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "xpub" TEXT NOT NULL,
    "next_index" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hd_root_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" SERIAL NOT NULL,
    "external_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deposit_addresses" (
    "id" SERIAL NOT NULL,
    "account_id" INTEGER NOT NULL,
    "hd_index" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deposit_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_external_id_key" ON "accounts"("external_id");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_addresses_account_id_key" ON "deposit_addresses"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_addresses_hd_index_key" ON "deposit_addresses"("hd_index");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_addresses_address_key" ON "deposit_addresses"("address");

-- AddForeignKey
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One HD root, a valid index counter, and addresses in one canonical form.
ALTER TABLE "hd_root" ADD CONSTRAINT "hd_root_single_row" CHECK ("id" = 1);
ALTER TABLE "hd_root" ADD CONSTRAINT "hd_root_next_index" CHECK ("next_index" >= 0);
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_hd_index" CHECK ("hd_index" >= 0);
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_address_format" CHECK ("address" ~ '^0x[0-9a-f]{40}$');
