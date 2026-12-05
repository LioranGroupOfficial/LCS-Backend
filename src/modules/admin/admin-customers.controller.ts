import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { connectToDatabase, ManagedDatabase, User } from '../../database';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api/admin/customers')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin')
export class AdminCustomersController {
  @Get()
  async list(@Query() query: Record<string, unknown>) {
    await connectToDatabase();
    const page = parsePageParams(query, 100);
    const users = await User.find({ role: 'customer' }).sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean<any[]>();
    const ids = users.map((user) => user._id);
    const instances = ids.length ? await ManagedDatabase.find({ customerId: { $in: ids }, status: { $nin: ['DELETED', 'TERMINATED'] } }).select('customerId').lean<any[]>() : [];
    const counts = new Map<string, number>();
    for (const instance of instances) counts.set(String(instance.customerId), (counts.get(String(instance.customerId)) || 0) + 1);
    const result = pageResult(users, page);
    return { success: true, customers: result.items.map((user) => this.view(user, counts.get(String(user._id)) || 0)), pagination: result.pagination };
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    await connectToDatabase();
    const user = await User.findOne({ _id: id, role: 'customer' }).select('-passwordHash -password -sessionVersion').lean<any>();
    if (!user) return { error: 'Customer not found.' };
    const instances = await ManagedDatabase.find({ customerId: id }).select('_id name status planId createdAt').sort({ createdAt: -1 }).lean<any[]>();
    return { success: true, customer: { ...this.view(user, instances.filter((item) => !['DELETED', 'TERMINATED'].includes(item.status)).length), instances } };
  }

  private view(user: any, activeInstancesCount: number) {
    const verification = user.accountVerification || { feePaid: Boolean(user.accountRegistrationPaid), amountPaid: user.accountRegistrationPaid ? 30 : 0, currency: 'INR', status: user.accountRegistrationPaid ? 'VERIFIED' : 'UNPAID' };
    return { id: String(user._id), name: user.profile?.fullName || user.email.split('@')[0], email: user.email, emailVerified: Boolean(user.emailVerified), emailVerifiedAt: user.emailVerifiedAt || null, accountVerification: verification, accountRegistrationPaid: Boolean(user.accountRegistrationPaid), activeInstancesCount, createdAt: user.createdAt };
  }
}
