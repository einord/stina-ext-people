/**
 * People Registry Types
 *
 * Type definitions for the People Registry extension.
 */

/**
 * Tier classification for a person.
 *
 * - `close`: family, close friends — surfaced in Stina's initial context.
 * - `known`: colleagues, acquaintances — available but not surfaced by default.
 * - `transient`: one-off encounters — auto-archived after a configured number
 *   of inactive days (default 90).
 */
export type PersonTier = 'close' | 'known' | 'transient'

/**
 * Person record stored in the storage collection.
 * Each person document is stored as JSON in the user-scoped storage.
 */
export interface Person {
  /** Unique identifier */
  id: string
  /** Display name */
  name: string
  /** Normalized name for searching (lowercase, trimmed) */
  normalizedName: string
  /** Optional description or notes about the person */
  description?: string
  /** Additional metadata */
  metadata?: PersonMetadata
  /** Tier classification — controls visibility and auto-archival behaviour */
  tier: PersonTier
  /** ISO timestamp of the most recent mention/interaction with this person */
  lastMentionedAt: string
  /** ISO timestamp when the person was archived (soft delete); unset when active */
  archivedAt?: string
  /** ISO timestamp when created */
  createdAt: string
  /** ISO timestamp when last updated */
  updatedAt: string
}

/**
 * Additional metadata that can be stored about a person
 */
export interface PersonMetadata {
  /** Relationship to the user (e.g., "friend", "colleague", "family") */
  relationship?: string
  /** Email address */
  email?: string
  /** Phone number */
  phone?: string
  /** Birthday (ISO date string) */
  birthday?: string
  /** Workplace or company */
  workplace?: string
  /** Any other custom fields */
  [key: string]: unknown
}

/**
 * Input for creating or updating a person
 */
export interface PersonInput {
  /** Name (required for create) */
  name?: string
  /** Description or notes */
  description?: string
  /** Additional metadata */
  metadata?: PersonMetadata
  /** Tier classification — required when creating, optional when updating */
  tier?: PersonTier
}

/**
 * Search/filter options for listing people
 */
export interface ListPeopleOptions {
  /** Search query (matches name) */
  query?: string
  /** Maximum number of results */
  limit?: number
  /** Offset for pagination */
  offset?: number
  /** Filter by a specific tier */
  tier?: PersonTier
  /** Include archived people in the results (default: false) */
  includeArchived?: boolean
}
