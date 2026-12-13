import {
  IsIn,
  IsOptional,
  IsString,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsWebhookHeaders, WebhookMethod } from '../webhook-config';

export class IntegrationProfileDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsString()
  webhookUrl?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['GET', 'POST', 'PUT'])
  webhookMethod?: WebhookMethod;

  @ValidateIf((_object, value) => value !== undefined)
  @IsWebhookHeaders()
  webhookHeaders?: Record<string, string>;

  @IsOptional()
  @IsString()
  webhookBodyTemplate?: string | null;

  @IsOptional()
  @IsString()
  googleSheetUrl?: string | null;

  @IsOptional()
  googleSheetMeta?: Record<string, unknown> | null;
}
