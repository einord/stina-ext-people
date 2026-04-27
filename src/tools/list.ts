/**
 * List People Tool
 *
 * Search and list people in the registry.
 */

import type { Tool, ToolResult, ExecutionContext } from '@stina/extension-api/runtime'
import { PeopleRepository } from '../db/repository.js'
import { ensureArchiveScheduled } from '../scheduler.js'

/** Allowed tier values for filtering. */
type PersonTier = 'close' | 'known' | 'transient'

/**
 * Parameters for the list tool
 */
interface ListParams {
  /** Search query (optional) */
  query?: string
  /** Maximum results (default: 20) */
  limit?: number
  /** Filter by tier */
  tier?: PersonTier
  /** Include archived people in results (default: false) */
  includeArchived?: boolean
}

/**
 * Create the list people tool.
 * Uses user-scoped storage to ensure each user sees only their own people.
 *
 * @returns The Tool instance for listing people
 */
export function createListTool(): Tool {
  return {
    id: 'people_list',
    name: 'List People',
    description:
      'Search and list people. Filter by `tier` to narrow scope: use `close` for family/close circle, `known` for colleagues/acquaintances, `transient` for casual mentions. Without a tier filter, returns all non-archived people sorted by tier (close first).',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query to filter people by name',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
        },
        tier: {
          type: 'string',
          enum: ['close', 'known', 'transient'],
          description: 'Filter by relationship tier',
        },
        includeArchived: {
          type: 'boolean',
          description: 'Include archived people in the results (default: false)',
        },
      },
    },

    async execute(params: Record<string, unknown>, execContext: ExecutionContext): Promise<ToolResult> {
      try {
        // Lazily ensure the per-user auto-archive job is scheduled. Helper
        // swallows its own errors so this never blocks the tool call.
        await ensureArchiveScheduled(execContext)

        const { query, limit = 20, tier, includeArchived = false } = params as ListParams

        // Create repository with user-scoped storage
        const repository = new PeopleRepository(execContext.userStorage)

        const people = await repository.list({
          query,
          limit: Math.min(limit, 100), // Cap at 100
          tier,
          includeArchived,
        })

        if (people.length === 0) {
          return {
            success: true,
            data: {
              count: 0,
              people: [],
              message: query
                ? `No people found matching "${query}"`
                : 'No people in the registry yet',
            },
          }
        }

        return {
          success: true,
          data: {
            count: people.length,
            people: people.map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
              relationship: p.metadata?.relationship,
              tier: p.tier,
            })),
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
