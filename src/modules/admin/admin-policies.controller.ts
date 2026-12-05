import { Controller, Get, UseGuards } from '@nestjs/common';
import { connectToDatabase, PolicyAcceptance, PolicyDocument } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';

@Controller('api/admin/policies')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminPoliciesController {
  @Get()
  async list() {
    await connectToDatabase();
    const [policies, acceptanceCount] = await Promise.all([
      PolicyDocument.find().sort({ slug: 1, version: -1 }).lean<any[]>(),
      PolicyAcceptance.countDocuments(),
    ]);
    return { success: true, policies, acceptanceCount };
  }
}
