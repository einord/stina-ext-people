/**
 * People Registry Extension for Stina
 *
 * Keep track of people mentioned in conversations.
 * Stina can remember names, relationships, and details about the people in your life.
 *
 * This extension uses user-scoped storage, meaning each user has their own isolated
 * people registry that is not shared with other users.
 *
 * @module stina-ext-people
 */

import {
  initializeExtension,
  type ExtensionContext,
  type ExecutionContext,
  type Disposable,
} from '@stina/extension-api/runtime'
import type { SchedulerAPI, SchedulerFirePayload } from '@stina/extension-api'

import {
  createListTool,
  createGetTool,
  createUpsertTool,
  createDeleteTool,
  createArchiveTool,
} from './tools/index.js'
import { PeopleRepository } from './db/repository.js'
import {
  ARCHIVE_JOB_ID,
  ARCHIVE_JOB_CRON,
  setSchedulerContext,
  clearSchedulerContext,
} from './scheduler.js'

/** Default number of days before a transient person is auto-archived. */
const DEFAULT_TRANSIENT_ARCHIVE_DAYS = 90

/**
 * Resolve the configured number of days a transient person can stay
 * un-mentioned before being auto-archived.
 *
 * Falls back to {@link DEFAULT_TRANSIENT_ARCHIVE_DAYS} if the value is
 * missing or invalid.
 *
 * @param context - The extension context (used for config lookup).
 * @returns The configured archive threshold in days.
 */
function resolveTransientArchiveDays(context: ExtensionContext): number {
  // The config API surface differs slightly across hosts; tolerate both
  // a synchronous record-style and a get(key) style if either is present.
  const config = (context as ExtensionContext & {
    config?: Record<string, unknown> & { get?: (key: string) => unknown }
  }).config

  let raw: unknown
  if (config) {
    if (typeof config.get === 'function') {
      raw = config.get('transientArchiveDays')
    } else {
      raw = config.transientArchiveDays
    }
  }

  const days = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(days) || days <= 0) {
    return DEFAULT_TRANSIENT_ARCHIVE_DAYS
  }
  return Math.floor(days)
}

/**
 * Handle a fire of the stale-transient archival job for one user.
 *
 * Looks up all transient people whose `lastMentionedAt` is older than the
 * configured threshold and soft-archives each of them.
 *
 * @param context - The extension context (used for config and logging).
 * @param execContext - The request-scoped execution context for the firing user.
 */
async function handleArchiveJobFire(
  context: ExtensionContext,
  execContext: ExecutionContext,
): Promise<void> {
  const days = resolveTransientArchiveDays(context)
  const repository = new PeopleRepository(execContext.userStorage)

  let stalePeople: Array<{ id: string }> = []
  try {
    stalePeople = (await repository.findStaleTransient(days)) as Array<{ id: string }>
  } catch (error) {
    context.log.warn('Failed to query stale transient people', {
      error: error instanceof Error ? error.message : String(error),
      userId: execContext.userId,
    })
    return
  }

  let archivedCount = 0
  for (const person of stalePeople) {
    try {
      await repository.archive(person.id)
      archivedCount += 1
    } catch (error) {
      context.log.warn('Failed to archive stale transient person', {
        personId: person.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  context.log.info('Archived stale transient people', {
    archivedCount,
    thresholdDays: days,
    userId: execContext.userId,
  })
}

/**
 * Extension activation.
 *
 * Called when the extension is loaded by Stina.
 * Registers all tools for managing people in the registry, and (when the
 * scheduler permission is granted) wires up the nightly archival job's
 * fire handler.
 *
 * Each tool uses user-scoped storage (`userStorage`) to ensure data isolation
 * between users.
 *
 * @param context - The extension context provided by Stina.
 * @returns A {@link Disposable} that cleans up registered tools and scheduler
 *          callbacks when the extension is deactivated.
 */
function activate(context: ExtensionContext): Disposable {
  context.log.info('Activating People Registry extension')

  // Create and register tools
  // Note: Tools use userStorage from ExecutionContext for user-scoped data.
  const listTool = createListTool()
  const getTool = createGetTool()
  const upsertTool = createUpsertTool()
  const deleteTool = createDeleteTool()
  const archiveTool = createArchiveTool()

  const disposables: Disposable[] = [
    context.tools!.register(listTool),
    context.tools!.register(getTool),
    context.tools!.register(upsertTool),
    context.tools!.register(deleteTool),
    context.tools!.register(archiveTool),
  ]

  // Wire up the nightly stale-transient archival job.
  //
  // The scheduler API requires every job to be associated with a userId
  // (see SchedulerJobRequest). The activation context is system-scoped, so
  // we cannot call schedule() here. Instead the tools call
  // ensureArchiveScheduled(execContext) lazily on first invocation per user.
  // We only need to install the fire handler now and expose `context` to
  // the scheduler helper module via setSchedulerContext().
  setSchedulerContext(context)
  const scheduler = (context as ExtensionContext & { scheduler?: SchedulerAPI }).scheduler
  if (scheduler) {
    const onFireDisposable = scheduler.onFire(
      async (payload: SchedulerFirePayload, execContext: ExecutionContext) => {
        // Only react to our own job id. Match by prefix so the per-user
        // suffixed ids (`<prefix>:<userId>`) also fire this handler.
        if (!payload.id.startsWith(ARCHIVE_JOB_ID)) {
          return
        }
        await handleArchiveJobFire(context, execContext)
      },
    )
    disposables.push(onFireDisposable)
    context.log.info('Stale-transient archival fire handler registered', {
      jobId: ARCHIVE_JOB_ID,
      cron: ARCHIVE_JOB_CRON,
    })
  } else {
    context.log.info('Scheduler API not available; auto-archive disabled')
  }

  context.log.info('People Registry tools registered', {
    tools: ['people_list', 'people_get', 'people_upsert', 'people_delete', 'people_archive'],
    schedulerEnabled: !!scheduler,
  })

  // Return combined disposable
  return {
    dispose: () => {
      for (const d of disposables) {
        d.dispose()
      }
      clearSchedulerContext()
      context.log.info('People Registry extension deactivated')
    },
  }
}

/**
 * Extension deactivation.
 *
 * Called when the extension is unloaded.
 * Cleanup is handled by the disposable returned from activate.
 */
function deactivate(): void {
  // Cleanup is handled by the disposable returned from activate
}

// Initialize the extension runtime
initializeExtension({ activate, deactivate })
