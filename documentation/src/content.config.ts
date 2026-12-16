/**
 * Content collections of the documentation site.
 *
 * - `docs`: the pages, under `src/content/docs/<language>/`.
 * - `i18n`: texts of the site's own interface that replace Starlight's, one
 *   JSON file per language under `src/content/i18n/`. Only French has one:
 *   it rewords the notice shown on a page that exists in English only,
 *   which is the lasting state of the generated API reference.
 */
import { defineCollection } from 'astro:content';
import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
