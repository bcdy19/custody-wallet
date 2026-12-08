import { Global, Module } from '@nestjs/common';
import { KeysService } from './keys.service.js';
import { SignerService } from './signer.service.js';

@Global()
@Module({
  providers: [KeysService, SignerService],
  exports: [KeysService, SignerService],
})
export class KeysModule {}
