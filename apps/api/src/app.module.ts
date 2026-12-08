import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccountsModule } from './accounts/accounts.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { ChainModule } from './chain/chain.module.js';
import { validateEnv } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { DepositsModule } from './deposits/deposits.module.js';
import { HealthController } from './health/health.controller.js';
import { KeysModule } from './keys/keys.module.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { SweepsModule } from './sweeps/sweeps.module.js';
import { WalletsModule } from './wallets/wallets.module.js';
import { WithdrawalsModule } from './withdrawals/withdrawals.module.js';
import { WorkersModule } from './workers/workers.module.js';

// forRoot reads the environment when it is called, not when this file is imported, so a test can
// point each app at its own database.
@Module({})
export class AppModule {
  static forRoot(): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
        DbModule,
        ChainModule,
        KeysModule,
        LedgerModule,
        WorkersModule,
        AccountsModule,
        AssetsModule,
        DepositsModule,
        SweepsModule,
        WalletsModule,
        WithdrawalsModule,
      ],
      controllers: [HealthController],
    };
  }
}
