/**
 * Upsert Person Tool
 *
 * Add a new person or update an existing person's information.
 */

import type { Tool, ToolResult, ExecutionContext } from '@stina/extension-api/runtime'
import { PeopleRepository } from '../db/repository.js'
import type { PersonMetadata } from '../types.js'
import { ensureArchiveScheduled } from '../scheduler.js'

/** Allowed tier values for a person. */
type PersonTier = 'close' | 'known' | 'transient'

const VALID_TIERS: readonly PersonTier[] = ['close', 'known', 'transient']

/**
 * Parameters for the upsert tool
 */
interface UpsertParams {
  /** Person ID (optional, for updates) */
  id?: string
  /** Person name (required) */
  name: string
  /** Description or notes about the person */
  description?: string
  /** Relationship to the user */
  relationship?: string
  /** Email address */
  email?: string
  /** Phone number */
  phone?: string
  /** Birthday (ISO date string) */
  birthday?: string
  /** Workplace or company */
  workplace?: string
  /** Relationship tier */
  tier?: PersonTier
}

/**
 * Create the upsert person tool.
 * Uses user-scoped storage to ensure proper data isolation.
 *
 * @returns The Tool instance for adding/updating people
 */
export function createUpsertTool(): Tool {
  return {
    id: 'people_upsert',
    name: 'Add/Update Person',
    description:
      "Add or update a person. **Tier guidance:** `close` = family, partner, or close friends — these appear in Stina's initial conversation context. `known` = colleagues, regular acquaintances. `transient` = one-off mentions, people met briefly (auto-archived after a period of no mention). When creating a new person and you're unsure which tier fits, ASK THE USER ('Är X någon du står nära, en bekant, eller någon du nämnde i förbigående?') before saving. When updating, only include `tier` if the relationship has clearly changed.",
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The unique ID of the person to update',
        },
        name: {
          type: 'string',
          description: 'The name of the person (required)',
        },
        description: {
          type: 'string',
          description: 'A description or notes about this person',
        },
        relationship: {
          type: 'string',
          description: 'The relationship to the user (e.g., friend, colleague, family)',
        },
        email: {
          type: 'string',
          description: 'Email address',
        },
        phone: {
          type: 'string',
          description: 'Phone number',
        },
        birthday: {
          type: 'string',
          description: 'Birthday in ISO format (YYYY-MM-DD)',
        },
        workplace: {
          type: 'string',
          description: 'Workplace or company name',
        },
        tier: {
          type: 'string',
          enum: ['close', 'known', 'transient'],
          description:
            'The relationship tier. Required for new persons. For updates, omit unless explicitly changing tier.',
        },
      },
      required: ['name'],
    },

    async execute(params: Record<string, unknown>, execContext: ExecutionContext): Promise<ToolResult> {
      try {
        // Lazily ensure the per-user auto-archive job is scheduled.
        await ensureArchiveScheduled(execContext)

        const {
          id,
          name,
          description,
          relationship,
          email,
          phone,
          birthday,
          workplace,
          tier,
        } = params as Partial<UpsertParams>

        // When updating by ID, name is optional; when creating/upserting by name, name is required
        if (!id && (!name || typeof name !== 'string' || name.trim() === '')) {
          return {
            success: false,
            error: 'Name is required when not updating by ID',
          }
        }

        // Validate tier value if provided
        if (tier !== undefined && !VALID_TIERS.includes(tier)) {
          return {
            success: false,
            error: `Invalid tier "${tier}". Must be one of: ${VALID_TIERS.join(', ')}`,
          }
        }

        // Create repository with user-scoped storage
        const repository = new PeopleRepository(execContext.userStorage)

        // Build metadata from provided fields
        // Track which fields were explicitly provided (even if empty string, to allow clearing)
        const hasMetadataFields =
          relationship !== undefined ||
          email !== undefined ||
          phone !== undefined ||
          birthday !== undefined ||
          workplace !== undefined

        if (id) {
          // When updating by ID, we need to merge metadata with existing values
          const existing = await repository.getById(id)
          if (!existing) {
            return {
              success: false,
              error: `No person found with ID "${id}"`,
            }
          }

          // Start with existing metadata or empty object
          const mergedMetadata: PersonMetadata = { ...(existing.metadata || {}) }

          // Update only the fields that were explicitly provided
          // Empty strings clear the field (set to undefined)
          if (relationship !== undefined) {
            mergedMetadata.relationship = relationship.trim() || undefined
          }
          if (email !== undefined) {
            mergedMetadata.email = email.trim() || undefined
          }
          if (phone !== undefined) {
            mergedMetadata.phone = phone.trim() || undefined
          }
          if (birthday !== undefined) {
            mergedMetadata.birthday = birthday.trim() || undefined
          }
          if (workplace !== undefined) {
            mergedMetadata.workplace = workplace.trim() || undefined
          }

          const updated = await repository.update(id, {
            name: name?.trim(),
            description,
            // Only update metadata if at least one metadata field was provided
            metadata: hasMetadataFields ? mergedMetadata : undefined,
            // Preserve existing tier if not explicitly provided
            tier,
          })

          // Bump lastMentionedAt — update() does not do this automatically per the contract
          await repository.touchLastMentioned(updated!.id)

          return {
            success: true,
            data: {
              id: updated!.id,
              name: updated!.name,
              description: updated!.description,
              metadata: updated!.metadata,
              tier: updated!.tier,
              created: false,
              message: `Updated information for "${updated!.name}"`,
            },
          }
        }

        // For create/upsert by name, build metadata from provided fields
        const metadata: PersonMetadata = {}
        if (relationship?.trim()) metadata.relationship = relationship.trim()
        if (email?.trim()) metadata.email = email.trim()
        if (phone?.trim()) metadata.phone = phone.trim()
        if (birthday?.trim()) metadata.birthday = birthday.trim()
        if (workplace?.trim()) metadata.workplace = workplace.trim()

        // Check whether the person already exists by name — determines whether tier is required
        const existingByName = await repository.getByName(name!.trim())

        if (!existingByName && tier === undefined) {
          // Creating a brand new person — tier is mandatory
          return {
            success: false,
            error:
              'tier is required when creating a new person — ask the user which tier fits (close = family/close friends, known = colleagues/acquaintances, transient = one-off mentions)',
          }
        }

        const { person, created } = await repository.upsert({
          name: name!.trim(),
          description,
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
          // On create the tier is required and present; on update keep existing unless explicitly changed
          tier,
        })

        // Bump lastMentionedAt — upsert() does not do this automatically per the contract
        await repository.touchLastMentioned(person.id)

        return {
          success: true,
          data: {
            id: person.id,
            name: person.name,
            description: person.description,
            metadata: person.metadata,
            tier: person.tier,
            created,
            message: created
              ? `Added "${person.name}" to the registry`
              : `Updated information for "${person.name}"`,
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
