-- One row only: the chain this database is bound to.
ALTER TABLE "network" ADD CONSTRAINT "network_single_row" CHECK ("id" = 1);
