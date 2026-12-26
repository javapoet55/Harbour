-- Agenda, calendar sync, notification list and the every-minute reminder tick read these tables in full without them.
CREATE INDEX "CalendarEvent_userId_startAt_idx" ON "CalendarEvent"("userId", "startAt");
CREATE INDEX "CalendarEvent_connectionId_idx" ON "CalendarEvent"("connectionId");
CREATE INDEX "Reminder_status_fireAt_idx" ON "Reminder"("status", "fireAt");
CREATE INDEX "Reminder_userId_fireAt_idx" ON "Reminder"("userId", "fireAt");
CREATE INDEX "Reminder_taskId_idx" ON "Reminder"("taskId");
CREATE INDEX "NotificationAttempt_reminderId_idx" ON "NotificationAttempt"("reminderId");
CREATE INDEX "Subtask_taskId_idx" ON "Subtask"("taskId");
