import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AdminAuthExceptionFilter } from './admin-auth-exception.filter';
import { AdminAuthService } from './admin-auth.service';
import { AdminUsersService } from './admin-users.service';

@Global()
@Module({
  providers: [
    AdminAuthService,
    AdminUsersService,
    {
      provide: APP_FILTER,
      useClass: AdminAuthExceptionFilter,
    },
  ],
  exports: [AdminAuthService, AdminUsersService],
})
export class AdminAuthModule {}
