import {
  IsArray,
  IsIn,
  ValidateIf,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';

import { IsWebhookHeaders, WebhookMethod } from '../webhook-config';

export class CreateFormDto {
  @IsString()
  @MinLength(1)
  title!: string;

  @IsOptional()
  @IsString()
  categoryId?: string | null;

  @IsString()
  @MinLength(1)
  key!: string;

  @IsString()
  @MinLength(1)
  slug!: string;

  @IsArray()
  body!: Record<string, unknown>[];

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

  @IsOptional()
  @IsBoolean()
  otpEnabled?: boolean;

  @IsOptional()
  @IsString()
  otpField?: string | null;

  @IsOptional()
  @IsString()
  otpTemplate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(4)
  @Max(10)
  otpLength?: number;

  @IsOptional()
  @IsBoolean()
  sendUtmToWebhook?: boolean;

  @IsOptional()
  @IsBoolean()
  sendUtmToSheet?: boolean;

  @IsOptional()
  @IsString()
  profileId?: string | null;

  @IsOptional()
  @IsBoolean()
  paymentEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  abandonedCartEnabled?: boolean;

  @IsOptional()
  @IsString()
  abandonedProfileId?: string | null;

  @IsOptional()
  @IsString()
  abandonedWebhookUrl?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['GET', 'POST', 'PUT'])
  abandonedWebhookMethod?: WebhookMethod;

  @ValidateIf((_object, value) => value !== undefined)
  @IsWebhookHeaders()
  abandonedWebhookHeaders?: Record<string, string>;

  @IsOptional()
  @IsString()
  abandonedWebhookBodyTemplate?: string | null;

  @IsOptional()
  @IsArray()
  productIds?: string[];
}

export class UpdateFormDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  title?: string;

  @IsOptional()
  @IsString()
  categoryId?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  slug?: string;

  @IsOptional()
  @IsArray()
  body?: Record<string, unknown>[];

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

  @IsOptional()
  @IsBoolean()
  otpEnabled?: boolean;

  @IsOptional()
  @IsString()
  otpField?: string | null;

  @IsOptional()
  @IsString()
  otpTemplate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(4)
  @Max(10)
  otpLength?: number;

  @IsOptional()
  @IsBoolean()
  sendUtmToWebhook?: boolean;

  @IsOptional()
  @IsBoolean()
  sendUtmToSheet?: boolean;

  @IsOptional()
  @IsString()
  profileId?: string | null;

  @IsOptional()
  @IsBoolean()
  paymentEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  abandonedCartEnabled?: boolean;

  @IsOptional()
  @IsString()
  abandonedProfileId?: string | null;

  @IsOptional()
  @IsString()
  abandonedWebhookUrl?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['GET', 'POST', 'PUT'])
  abandonedWebhookMethod?: WebhookMethod;

  @ValidateIf((_object, value) => value !== undefined)
  @IsWebhookHeaders()
  abandonedWebhookHeaders?: Record<string, string>;

  @IsOptional()
  @IsString()
  abandonedWebhookBodyTemplate?: string | null;

  @IsOptional()
  @IsArray()
  productIds?: string[];
}

export class SubmitFormDto {
  // payload آزاد؛ اعتبارسنجی سمت سرویس انجام می‌شه
  [key: string]: unknown;
}
