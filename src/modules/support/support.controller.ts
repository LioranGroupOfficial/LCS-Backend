import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { connectToDatabase, SupportTicket, TicketMessage } from '../../database';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { sendEmail, supportReplyTemplate } from '../../integrations/email';
import { getZodErrorMessage, SupportTicketSchema } from '../../common/validation/schemas';
import { AccountVerifiedGuard, RolesGuard, SessionAuthGuard } from '../../common/guards/auth.guards';
import { Roles } from '../../common/decorators/roles.decorator';
import { RateLimitService } from '../../common/guards/rate-limit.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

const MessageSchema = z.object({ body: z.string().min(1, 'Message cannot be empty').max(5000) });
const StaffMessageSchema = z.object({ body: z.string().min(1).max(5000), isInternal: z.boolean().default(false) });
const StatusSchema = z.object({ status: z.enum(['OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED']) });

@Controller('api/customer/tickets')
@UseGuards(AccountVerifiedGuard)
export class CustomerSupportController {
  constructor(private readonly rateLimit: RateLimitService) {}
  @Get() async list(@Req() req: Request, @Query() query: Record<string, unknown>) { await connectToDatabase(); const page = parsePageParams(query, 100); const tickets = await SupportTicket.find({ userId: req.authUser!.userId }).select('_id ticketNumber category subject description priority status createdAt updatedAt closedAt').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(tickets, page); return { tickets: result.items, pagination: result.pagination }; }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const ticket = await SupportTicket.findOne({ _id: id, userId: req.authUser!.userId }).lean<any>(); if (!ticket) return this.fail(res, 404, { error: 'Ticket not found.' }); const messages = await TicketMessage.find({ ticketId: id, isInternal: false }).sort({ createdAt: 1 }).lean<any[]>(); return { ticket, messages }; }
  @Post() async create(@Req() req: Request, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    const limited = this.rateLimit.check('ticket_create', req.authUser!.userId); if (!limited.allowed) return this.fail(res, 429, { error: 'Too many tickets submitted. Please wait before creating another.' });
    const parsed = SupportTicketSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: getZodErrorMessage(parsed.error) });
    await connectToDatabase(); const count = await SupportTicket.countDocuments(); const ticketNumber = `TKT-${String(count + 1).padStart(5, '0')}`; const data = parsed.data;
    const ticket = await SupportTicket.create({ userId: req.authUser!.userId, ticketNumber, category: data.category, subject: data.subject, description: data.description, priority: data.priority, status: 'OPEN', url: data.url || undefined, environment: data.environment || undefined });
    await TicketMessage.create({ ticketId: ticket._id, authorId: req.authUser!.userId, authorRole: req.authUser!.role, body: data.description, isInternal: false });
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'TICKET_CREATED', entityType: 'SupportTicket', entityId: ticket._id.toString(), metadata: { ticketNumber, category: data.category, priority: data.priority }, ip: req.ip });
    await createNotification({ userId: req.authUser!.userId, type: 'GENERAL', title: `Ticket ${ticketNumber} opened`, body: "Your support ticket has been received. We'll respond during support hours.", link: `/support/${ticket._id.toString()}` });
    return { success: true, ticketId: ticket._id.toString(), ticketNumber };
  }
  @Post(':id/messages') async message(@Req() req: Request, @Param('id') id: string, @Body() body: any, @Res({ passthrough: true }) res: Response) { const parsed = MessageSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: getZodErrorMessage(parsed.error) }); await connectToDatabase(); const ticket = await SupportTicket.findById(id); if (!ticket) return this.fail(res, 404, { error: 'Ticket not found.' }); if (ticket.userId.toString() !== req.authUser!.userId && req.authUser!.role === 'customer') return this.fail(res, 403, { error: 'Unauthorized.' }); if (ticket.status === 'CLOSED') return this.fail(res, 400, { error: 'This ticket is closed and cannot receive replies.' }); const message = await TicketMessage.create({ ticketId: ticket._id, authorId: req.authUser!.userId, authorRole: req.authUser!.role, body: parsed.data.body, isInternal: false }); if (req.authUser!.role === 'customer') await SupportTicket.findByIdAndUpdate(ticket._id, { status: 'OPEN' }); await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'ADMIN_ACTION', entityType: 'SupportTicket', entityId: id, metadata: { action: 'REPLY_TICKET', messageId: message._id.toString() } }); return { success: true, message }; }
  @Post(':id/close') async close(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) { await connectToDatabase(); const ticket = await SupportTicket.findById(id); if (!ticket) return this.fail(res, 404, { error: 'Ticket not found.' }); if (ticket.userId.toString() !== req.authUser!.userId && req.authUser!.role === 'customer') return this.fail(res, 403, { error: 'Unauthorized.' }); await SupportTicket.findByIdAndUpdate(id, { status: 'CLOSED', closedAt: new Date() }); await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'TICKET_STATUS_CHANGED', entityType: 'SupportTicket', entityId: id, metadata: { newStatus: 'CLOSED', closedByCustomer: req.authUser!.role === 'customer' } }); return { success: true }; }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}

@Controller('api/admin/support')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('admin', 'support')
export class StaffSupportController {
  @Get()
  async list(@Query() query: Record<string, unknown>) {
    await connectToDatabase();
    const page = parsePageParams(query, 100);
    const tickets = await SupportTicket.find().populate('userId', 'email profile').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean<any[]>();
    const result = pageResult(tickets, page);
    return { tickets: result.items, pagination: result.pagination };
  }

  @Get(':id')
  async get(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    await connectToDatabase();
    const ticket = await SupportTicket.findById(id).populate('userId', 'email profile').lean<any>();
    if (!ticket) return this.fail(res, 404, { error: 'Ticket not found.' });
    const messages = await TicketMessage.find({ ticketId: id }).sort({ createdAt: 1 }).lean<any[]>();
    return { ticket, messages };
  }

  @Post(':id/messages')
  async message(@Req() req: Request, @Param('id') id: string, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    const parsed = StaffMessageSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: getZodErrorMessage(parsed.error) }); await connectToDatabase(); const ticket: any = await SupportTicket.findById(id).populate('userId'); if (!ticket) return this.fail(res, 404, { error: 'Ticket not found.' }); const customer = ticket.userId as any;
    const message = await TicketMessage.create({ ticketId: ticket._id, authorId: req.authUser!.userId, authorRole: req.authUser!.role, body: parsed.data.body, isInternal: parsed.data.isInternal });
    if (!parsed.data.isInternal) { await SupportTicket.findByIdAndUpdate(id, { status: 'WAITING_FOR_CUSTOMER' }); await createNotification({ userId: customer._id.toString(), type: 'SUPPORT_REPLY', title: `Reply on Ticket #${ticket.ticketNumber}`, body: parsed.data.body.length > 80 ? `${parsed.data.body.slice(0, 80)}...` : parsed.data.body, link: `/support/${ticket._id.toString()}` }); const appUrl = process.env.APP_URL || 'https://app.liorandb.com'; await sendEmail({ to: customer.email, subject: `New reply on ticket #${ticket.ticketNumber} — LioranDB Support`, html: supportReplyTemplate(customer.profile?.fullName || customer.email, ticket.subject, parsed.data.body, `${appUrl}/support/${ticket._id.toString()}`) }); }
    await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'ADMIN_ACTION', entityType: 'SupportTicket', entityId: id, metadata: { action: parsed.data.isInternal ? 'INTERNAL_NOTE' : 'STAFF_REPLY' } }); return { success: true, message };
  }
  @Post(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: any, @Res({ passthrough: true }) res: Response) { const parsed = StatusSchema.safeParse(body); if (!parsed.success) return this.fail(res, 400, { error: getZodErrorMessage(parsed.error) }); await connectToDatabase(); const exists = await SupportTicket.findById(id); if (!exists) return this.fail(res, 404, { error: 'Ticket not found.' }); const update: any = { status: parsed.data.status }; if (parsed.data.status === 'RESOLVED') update.resolvedAt = new Date(); if (parsed.data.status === 'CLOSED') update.closedAt = new Date(); await SupportTicket.findByIdAndUpdate(id, update); await createAuditLog({ actorId: req.authUser!.userId, actorRole: req.authUser!.role, action: 'TICKET_STATUS_CHANGED', entityType: 'SupportTicket', entityId: id, metadata: { newStatus: parsed.data.status } }); return { success: true, status: parsed.data.status }; }
  private fail<T>(res: Response, status: number, body: T) { res.status(status); return body; }
}
