import z from '@deepseek-ai/schemastery'

/**
 * Settings namespace owned by this plugin.
 *
 * Must equal the `id` of the row this bundle's patch inserts; it is the key the
 * client's `configForms.get()` asks for.
 */
export const SETTINGS_NS = 'lite-notify'

/**
 * The plugin's `Config`, resolved by the loader from this export
 * (`entry.fiber.runtime.Config`) and served to the settings editor. Without it
 * the namespace is never projected and every client write fails.
 *
 * - **A volatile root** (mirrors `dsh-balance-line`): the loader hands the value
 *   over as a live reference and commits edits in place; a non-volatile schema
 *   would consider the config changed on every settings write and remount the
 *   plugin.
 * - **`any`, not a field-by-field object**: the settings service projects values
 *   *through* the schema, so a declared object schema silently drops fields a
 *   hand-edited document carries, including keys a future version adds.
 *   Validation stays in the client's lenient `normalizeConfig`.
 */
export const Config = z.any().volatile()
