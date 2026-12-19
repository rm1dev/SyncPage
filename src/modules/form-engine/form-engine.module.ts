import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { SyncModule } from '../sync/sync.module';
import { CategoryModule } from '../categories/category.module';
import { PaymentsModule } from '../payments/payments.module';
import { FormEngineController } from './form-engine.controller';
import { FormEngineService } from './form-engine.service';
import { WebhookService } from './webhook.service';
import { KavenegarService } from './kavenegar.service';
import { IntegrationProfileService } from './integration-profile.service';
import { AbandonedCartService } from './abandoned-cart.service';

@Module({
  imports: [
    forwardRef(() => SyncModule),
    CategoryModule,
    forwardRef(() => PaymentsModule),
  ],
  controllers: [FormEngineController],
  providers: [
    FormEngineService,
    WebhookService,
    AbandonedCartService,
    KavenegarService,
    IntegrationProfileService,
  ],
  exports: [
    FormEngineService,
    WebhookService,
    AbandonedCartService,
    KavenegarService,
    IntegrationProfileService,
  ],
})
export class FormEngineModule {}
