/**
 * People Repository
 *
 * CRUD operations for the People Registry using the Extension Storage API.
 * This provides a document-based storage approach instead of direct SQLite.
 */

import type { StorageAPI } from '@stina/extension-api/runtime'
import type { Person, PersonInput, PersonTier, ListPeopleOptions } from '../types.js'

/** Collection name for people documents */
const COLLECTION = 'people'

/**
 * Document structure stored in the collection.
 * This matches the Person interface but is stored as a JSON document.
 */
interface PersonDocument {
  id: string
  name: string
  normalizedName: string
  description?: string
  metadata?: {
    relationship?: string
    email?: string
    phone?: string
    birthday?: string
    workplace?: string
    [key: string]: unknown
  }
  /** Tier classification (may be missing on legacy documents — defaults to 'known' on read) */
  tier?: PersonTier
  /** ISO timestamp of last mention (may be missing on legacy documents — defaults to updatedAt on read) */
  lastMentionedAt?: string
  /** ISO timestamp when archived (soft delete); unset when active */
  archivedAt?: string
  createdAt: string
  updatedAt: string
}

/** Sort rank used to order tiers: close first, then known, then transient. */
const TIER_RANK: Record<PersonTier, number> = {
  close: 0,
  known: 1,
  transient: 2,
}

/**
 * Generate a unique ID for a new person.
 *
 * @returns A unique identifier string
 */
function generateId(): string {
  return `person_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

/**
 * Normalize a name for searching.
 * Converts to lowercase and trims whitespace.
 *
 * @param name - The name to normalize
 * @returns The normalized name
 */
function normalizeName(name: string): string {
  return name.toLowerCase().trim()
}

/**
 * Convert a document to a Person object.
 *
 * Performs lazy migration for legacy documents that lack `tier` or
 * `lastMentionedAt` — no DB writes are issued, defaults are applied in memory.
 *
 * @param doc - The document from storage
 * @returns A Person object
 */
function documentToPerson(doc: PersonDocument): Person {
  return {
    id: doc.id,
    name: doc.name,
    normalizedName: doc.normalizedName,
    description: doc.description,
    metadata: doc.metadata,
    tier: doc.tier ?? 'known',
    lastMentionedAt: doc.lastMentionedAt ?? doc.updatedAt,
    archivedAt: doc.archivedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

/**
 * People Repository class.
 *
 * Provides CRUD operations for managing people in the registry.
 * Uses the Extension Storage API for document-based persistence.
 * Each instance should be created with user-scoped storage for proper data isolation.
 */
export class PeopleRepository {
  private storage: StorageAPI

  /**
   * Create a new PeopleRepository.
   *
   * @param storage - The StorageAPI instance to use (should be userStorage for user-scoped data)
   */
  constructor(storage: StorageAPI) {
    this.storage = storage
  }

  /**
   * List people with optional filtering.
   *
   * Supports filtering by name query, tier and pagination. Archived people
   * are excluded unless `includeArchived` is true. Results are sorted by
   * tier (close → known → transient) and then by name; sorting is performed
   * in memory because the storage layer cannot express a custom tier order.
   *
   * @param options - Filter and pagination options
   * @returns Array of matching Person objects
   */
  async list(options: ListPeopleOptions = {}): Promise<Person[]> {
    const { query, limit = 50, offset = 0, tier, includeArchived = false } = options

    // Build the storage query. We fetch without storage-level limit/offset/sort
    // because tier-based ordering must be applied after lazy migration.
    const where: Record<string, unknown> = {}
    if (query) {
      where.normalizedName = { $contains: normalizeName(query) }
    }
    if (tier) {
      where.tier = tier
    }

    const docs = await this.storage.find<PersonDocument>(COLLECTION, where)

    let people = docs.map(documentToPerson)

    if (!includeArchived) {
      people = people.filter((p) => !p.archivedAt)
    }

    people.sort((a, b) => {
      const tierDiff = TIER_RANK[a.tier] - TIER_RANK[b.tier]
      if (tierDiff !== 0) return tierDiff
      return a.name.localeCompare(b.name)
    })

    return people.slice(offset, offset + limit)
  }

  /**
   * Get a person by ID.
   *
   * @param id - The unique identifier of the person
   * @returns The Person if found, or null if not found
   */
  async getById(id: string): Promise<Person | null> {
    const doc = await this.storage.get<PersonDocument>(COLLECTION, id)
    return doc ? documentToPerson(doc) : null
  }

  /**
   * Get a person by name (exact match on normalized name).
   *
   * @param name - The name to search for
   * @returns The Person if found, or null if not found
   */
  async getByName(name: string): Promise<Person | null> {
    const normalizedName = normalizeName(name)
    const doc = await this.storage.findOne<PersonDocument>(COLLECTION, {
      normalizedName: normalizedName,
    })
    return doc ? documentToPerson(doc) : null
  }

  /**
   * Create a new person.
   *
   * Tier is mandatory — Stina must consciously choose how prominent the
   * person should be — and an explicit error is thrown when it is missing.
   *
   * @param input - The person data including required name and tier
   * @returns The created Person object
   */
  async create(input: PersonInput & { name: string }): Promise<Person> {
    if (!input.tier) {
      throw new Error('PeopleRepository.create: `tier` is required (close | known | transient)')
    }

    const now = new Date().toISOString()
    const id = generateId()
    const normalizedName = normalizeName(input.name)

    const doc: PersonDocument = {
      id,
      name: input.name,
      normalizedName,
      description: input.description,
      metadata: input.metadata,
      tier: input.tier,
      lastMentionedAt: now,
      createdAt: now,
      updatedAt: now,
    }

    await this.storage.put(COLLECTION, id, doc)

    return documentToPerson(doc)
  }

  /**
   * Update an existing person.
   *
   * Does NOT bump `lastMentionedAt` — use {@link touchLastMentioned} for that.
   * Preserves `archivedAt` (use {@link archive} / {@link unarchive} to change it).
   *
   * @param id - The ID of the person to update
   * @param input - The fields to update
   * @returns The updated Person, or null if not found
   */
  async update(id: string, input: PersonInput): Promise<Person | null> {
    const existingDoc = await this.storage.get<PersonDocument>(COLLECTION, id)
    if (!existingDoc) return null

    const existing = documentToPerson(existingDoc)
    const now = new Date().toISOString()

    const doc: PersonDocument = {
      id: existing.id,
      name: input.name ?? existing.name,
      normalizedName: input.name ? normalizeName(input.name) : existing.normalizedName,
      description: input.description !== undefined ? input.description : existing.description,
      metadata: input.metadata !== undefined ? input.metadata : existing.metadata,
      tier: input.tier ?? existing.tier,
      lastMentionedAt: existing.lastMentionedAt,
      archivedAt: existing.archivedAt,
      createdAt: existing.createdAt,
      updatedAt: now,
    }

    await this.storage.put(COLLECTION, id, doc)

    return documentToPerson(doc)
  }

  /**
   * Create or update a person by name.
   *
   * If a person with the same normalized name exists, update them; otherwise
   * create a new person. When updating, an existing tier is preserved unless
   * the caller explicitly supplies a new one. When creating, `input.tier`
   * must be set.
   *
   * @param input - The person data including required name
   * @returns Object containing the person and whether it was newly created
   */
  async upsert(input: PersonInput & { name: string }): Promise<{ person: Person; created: boolean }> {
    const existing = await this.getByName(input.name)

    if (existing) {
      // Preserve existing tier when caller didn't specify one.
      const merged: PersonInput = { ...input, tier: input.tier ?? existing.tier }
      const updated = await this.update(existing.id, merged)
      return { person: updated!, created: false }
    } else {
      const created = await this.create(input)
      return { person: created, created: true }
    }
  }

  /**
   * Update only the `lastMentionedAt` timestamp for a person.
   *
   * Used when the person is referenced in a conversation but no other field
   * needs to change. No-op if the person does not exist.
   *
   * @param id - The ID of the person to touch
   */
  async touchLastMentioned(id: string): Promise<void> {
    const doc = await this.storage.get<PersonDocument>(COLLECTION, id)
    if (!doc) return

    const now = new Date().toISOString()
    const updated: PersonDocument = {
      ...doc,
      lastMentionedAt: now,
      updatedAt: now,
    }

    await this.storage.put(COLLECTION, id, updated)
  }

  /**
   * Soft-archive a person by setting `archivedAt` to the current time.
   *
   * Archived people are excluded from {@link list} unless `includeArchived`
   * is set. The underlying document is preserved.
   *
   * @param id - The ID of the person to archive
   * @returns The updated Person, or null if not found
   */
  async archive(id: string): Promise<Person | null> {
    const doc = await this.storage.get<PersonDocument>(COLLECTION, id)
    if (!doc) return null

    const now = new Date().toISOString()
    const updated: PersonDocument = {
      ...doc,
      archivedAt: now,
      updatedAt: now,
    }

    await this.storage.put(COLLECTION, id, updated)

    return documentToPerson(updated)
  }

  /**
   * Restore a previously archived person by clearing `archivedAt`.
   *
   * @param id - The ID of the person to unarchive
   * @returns The updated Person, or null if not found
   */
  async unarchive(id: string): Promise<Person | null> {
    const doc = await this.storage.get<PersonDocument>(COLLECTION, id)
    if (!doc) return null

    const now = new Date().toISOString()
    const updated: PersonDocument = {
      ...doc,
      updatedAt: now,
    }
    delete updated.archivedAt

    await this.storage.put(COLLECTION, id, updated)

    return documentToPerson(updated)
  }

  /**
   * Find transient people whose last mention is older than the given window.
   *
   * Already-archived people are excluded. Intended for the scheduler job that
   * auto-archives stale transient contacts.
   *
   * @param olderThanDays - Age threshold in days
   * @returns Array of stale transient Person objects
   */
  async findStaleTransient(olderThanDays: number): Promise<Person[]> {
    const docs = await this.storage.find<PersonDocument>(COLLECTION, { tier: 'transient' })
    const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000

    return docs
      .map(documentToPerson)
      .filter((p) => !p.archivedAt && Date.parse(p.lastMentionedAt) < cutoff)
  }

  /**
   * Delete a person by ID.
   *
   * @param id - The ID of the person to delete
   * @returns True if the person was deleted, false if not found
   */
  async delete(id: string): Promise<boolean> {
    const existing = await this.getById(id)
    if (!existing) return false

    return await this.storage.delete(COLLECTION, id)
  }

  /**
   * Delete a person by name.
   *
   * @param name - The name of the person to delete
   * @returns True if the person was deleted, false if not found
   */
  async deleteByName(name: string): Promise<boolean> {
    const existing = await this.getByName(name)
    if (!existing) return false

    return await this.storage.delete(COLLECTION, existing.id)
  }
}
