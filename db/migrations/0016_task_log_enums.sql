-- 0016: task_log enums (ADR-041). Created in their own migration because PostgreSQL
-- cannot use a newly created enum value in the same transaction.
create type task_log_kind as enum ('time', 'status', 'completion', 'period_closed');
create type task_time_source as enum ('manual', 'timer', 'event');
