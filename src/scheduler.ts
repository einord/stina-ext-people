/**
 * Scheduler helpers for the People Registry extension.
 *
 * The scheduler API requires every job to be associated with a userId.
 * Since extension activation is system-scoped, we cannot register the
 * archival job upfront. Instead we lazily schedule it the first time
 * we see a given user — typically when they invoke any people tool.
 *
 * @module stina-ext-people/scheduler
 */

import type { ExtensionContext, ExecutionContext } from '@stina/extension-api/runtime'
import type { SchedulerAPI } from '@stina/extension-api'

/** Job ID prefix for the nightly stale-transient archival job. */
export const ARCHIVE_JOB_ID = 'people-archive-stale-transient'
/** Cron expression: every night at 03:00. */
export const ARCHIVE_JOB_CRON = '0 3 * * *'

/**
 * Per-process set of userIds we have already scheduled the archive job for.
 * Resets on process restart, which is fine — the host treats `schedule()`
 * with the same id as idempotent (or we tolerate the duplicate-id error).
 */
const scheduledUsers = new Set<string>()

/** Cached extension context, set during activation. */
let cachedContext: ExtensionContext | undefined

/**
 * Provide the activated extension context to the scheduler helpers.
 *
 * Must be called once from the extension's activate() function so that
 * later calls to {@link ensureArchiveScheduled} can reach the scheduler API
 * and the logger.
 *
 * @param context - The extension activation context.
 */
export function setSchedulerContext(context: ExtensionContext): void {
  cachedContext = context
}

/**
 * Clear the cached extension context. Called on deactivation so a stale
 * reference is not retained between activations.
 */
export function clearSchedulerContext(): void {
  cachedContext = undefined
  scheduledUsers.clear()
}

/**
 * Build the per-user job id for the archive job.
 *
 * @param userId - The owning user.
 * @returns A scheduler job id of the form `<prefix>:<userId>`.
 */
export function buildArchiveJobId(userId: string): string {
  return `${ARCHIVE_JOB_ID}:${userId}`
}

/**
 * Ensure the nightly stale-transient archival job is scheduled for the
 * user attached to the given execution context.
 *
 * Safe to call from every tool invocation: only the first call per user
 * (in this process) actually talks to the scheduler. Failures are logged
 * but never thrown — auto-archiving must never block a tool call.
 *
 * @param execContext - The request-scoped execution context. Must carry a userId.
 */
export async function ensureArchiveScheduled(execContext: ExecutionContext): Promise<void> {
  const userId = execContext.userId
  if (!userId) {
    return
  }
  if (scheduledUsers.has(userId)) {
    return
  }

  const context = cachedContext
  // If activation never wired us up (shouldn't happen), bail silently.
  if (!context) {
    return
  }

  const scheduler = (context as ExtensionContext & { scheduler?: SchedulerAPI }).scheduler
  if (!scheduler) {
    // Permission not granted — mark as scheduled to avoid retrying every call.
    scheduledUsers.add(userId)
    context.log.info('Scheduler API not available; auto-archive disabled for user', {
      userId,
    })
    return
  }

  try {
    await scheduler.schedule({
      id: buildArchiveJobId(userId),
      schedule: { type: 'cron', cron: ARCHIVE_JOB_CRON },
      userId,
      misfire: 'skip',
    })
    scheduledUsers.add(userId)
    context.log.info('Scheduled stale-transient archival job for user', {
      userId,
      jobId: buildArchiveJobId(userId),
      cron: ARCHIVE_JOB_CRON,
    })
  } catch (error) {
    // Treat duplicate/idempotent failures as success — the job already exists.
    // For other errors we log and mark as scheduled so we don't hammer the
    // scheduler on every tool call. The next process restart will retry.
    scheduledUsers.add(userId)
    context.log.warn('Failed to schedule stale-transient archival job', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
