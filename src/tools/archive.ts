/**
 * Archive Person Tool
 *
 * Soft-archive a person so they are hidden from default listings while
 * keeping their record in the database for future reference.
 */

import type { Tool, ToolResult, ExecutionContext } from '@stina/extension-api/runtime'
import { PeopleRepository } from '../db/repository.js'
import { ensureArchiveScheduled } from '../scheduler.js'

/**
 * Parameters for the archive tool
 */
interface ArchiveParams {
  /** Person ID (required) */
  id: string
}

/**
 * Create the archive person tool.
 * Uses user-scoped storage to ensure proper data isolation.
 *
 * @returns The Tool instance for archiving people
 */
export function createArchiveTool(): Tool {
  return {
    id: 'people_archive',
    name: 'Archive Person',
    description:
      "Soft-archive a person. They remain in the database but are hidden from default listings. Use this for transient people the user doesn't need actively, or when promoting/demoting cleanup. Reversible via people_upsert with the same ID.",
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The unique ID of the person to archive',
        },
      },
      required: ['id'],
    },

    async execute(params: Record<string, unknown>, execContext: ExecutionContext): Promise<ToolResult> {
      try {
        // Lazily ensure the per-user auto-archive job is scheduled.
        await ensureArchiveScheduled(execContext)

        const { id } = params as Partial<ArchiveParams>

        if (!id || typeof id !== 'string' || id.trim() === '') {
          return {
            success: false,
            error: 'id is required',
          }
        }

        // Create repository with user-scoped storage
        const repository = new PeopleRepository(execContext.userStorage)

        // Verify the person exists before archiving so we can return a meaningful error/name
        const person = await repository.getById(id)
        if (!person) {
          return {
            success: false,
            error: `No person found with ID "${id}"`,
          }
        }

        await repository.archive(id)

        return {
          success: true,
          data: {
            id: person.id,
            name: person.name,
            message: `Archived "${person.name}"`,
          },
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}
