import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuthzModule } from '../authz/authz.module';

@Module({
  imports: [AuthzModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
