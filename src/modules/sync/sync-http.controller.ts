import {
  BadRequestException,
  Body,
  Controller,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { isMaster } from '../../config/role';
import { SubmissionSyncService } from './submission-sync.service';
import { FormSubmissionSyncPayload } from './sync.types';
import { SyncAuthGuard } from '../../common/guards/sync-auth.guard';

/**
 * مسیر HTTP برای سابمیشن‌های Edge→Master —
 * وقتی AMQP روی مسیر بین‌الملل ناپایداره، outbox نود از همین جا push می‌کنه
 */
@Controller()
export class SyncHttpController {
  constructor(private readonly submissions: SubmissionSyncService) {}

  @Post('api/internal/sync/submissions')
  @UseGuards(SyncAuthGuard)
  async receiveSubmission(@Body() body: unknown) {
    if (!isMaster()) {
      throw new NotFoundException('Not available on this node');
    }
    return this.submissions.receive(body as Partial<FormSubmissionSyncPayload>);
  }

  @Post('api/internal/sync/submissions/batch')
  @UseGuards(SyncAuthGuard)
  async receiveSubmissionBatch(
    @Body() body: { items: Partial<FormSubmissionSyncPayload>[] },
  ) {
    if (!isMaster()) {
      throw new NotFoundException('Not available on this node');
    }
    if (!body || !Array.isArray(body.items)) {
      throw new BadRequestException('items array is required');
    }

    // limit batch size to 20
    const items = body.items.slice(0, 20);
    const results = [];

    for (const item of items) {
      try {
        const res = await this.submissions.receive(item);
        results.push({
          idempotencyKey: item.idempotencyKey,
          status: res.duplicate ? 'duplicate' : 'accepted',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        results.push({
          idempotencyKey: item.idempotencyKey,
          status: 'failed',
          error: message,
        });
      }
    }

    return { ok: true, results };
  }
}
