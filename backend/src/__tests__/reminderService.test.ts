/**
 * ReminderService tests: an overdue work-log reminder must not be re-sent on
 * every hourly run, and reminders on trashed or cancelled tenders must not be
 * sent at all.
 */

import { ReminderService } from '../services/reminderService';
import db from '../config/database';
import { emailService } from '../services/emailService';
import { smsService } from '../services/smsService';

jest.mock('../config/database');
jest.mock('../utils/logger');
jest.mock('../services/emailService', () => ({
  emailService: { sendNotification: jest.fn() },
}));
jest.mock('../services/smsService', () => ({
  smsService: { sendNotification: jest.fn() },
}));

const query = db.query as unknown as jest.Mock;
const sendEmail = emailService.sendNotification as jest.Mock;
const sendSms = smsService.sendNotification as jest.Mock;

const reminder = {
  id: 7,
  tender_id: 3,
  action_required: 'Follow up with client',
  tender_number: 'T-001',
  tender_title: 'Sample tender',
  work_log_description: 'Called the client',
  due_date: '2026-01-01',
  creator_name: 'Creator',
  creator_email: 'creator@example.com',
};

const recipient = {
  id: 70,
  reminder_id: 7,
  email: 'recipient@example.com',
  phone_number: '+910000000000',
  user_email: null,
  user_phone: null,
  user_name: 'Recipient',
};

/** Answer each query by its SQL, so the tests don't depend on call order. */
function mockDb({ sentRecently }: { sentRecently: boolean }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM work_log_reminders r')) return [[reminder], []];
    if (sql.includes('FROM work_log_reminder_recipients')) return [[recipient], []];
    if (sql.includes('FROM work_log_reminder_sent')) return [sentRecently ? [{ 1: 1 }] : [], []];
    return [{ affectedRows: 1 }, []];
  });
}

const sqlCalls = (): string[] => query.mock.calls.map(([sql]) => String(sql));
const loggedSends = () => sqlCalls().filter((sql) => sql.includes('INSERT INTO work_log_reminder_sent'));

describe('ReminderService.sendReminders', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sendEmail.mockResolvedValue(undefined);
    sendSms.mockResolvedValue(undefined);
  });

  it('only picks up reminders on tenders that are not trashed or cancelled', async () => {
    mockDb({ sentRecently: false });
    await ReminderService.sendReminders();

    const pending = sqlCalls()[0];
    expect(pending).toContain('FROM work_log_reminders r');
    expect(pending).toContain('t.deleted_at IS NULL');
    expect(pending).toContain("t.status <> 'Cancelled'");
  });

  it('sends and logs a reminder the recipient has not had recently', async () => {
    mockDb({ sentRecently: false });
    await ReminderService.sendReminders();

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toBe('recipient@example.com');
    expect(sendEmail.mock.calls[0][1]).toBe('Action Required: Follow up with client - Tender T-001');
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(loggedSends()).toHaveLength(2); // one row for email, one for SMS
  });

  it('does not re-send to a recipient reminded within the resend interval', async () => {
    mockDb({ sentRecently: true });
    await ReminderService.sendReminders();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(sendSms).not.toHaveBeenCalled();
    expect(loggedSends()).toHaveLength(0);
  });

  it('checks the sent log for this reminder and recipient over the last 23 hours', async () => {
    mockDb({ sentRecently: false });
    await ReminderService.sendReminders();

    const check = query.mock.calls.find(([sql]) => String(sql).includes('FROM work_log_reminder_sent'));
    expect(check).toBeDefined();
    expect(check![1]).toEqual([reminder.id, recipient.id, 23]);
  });
});
