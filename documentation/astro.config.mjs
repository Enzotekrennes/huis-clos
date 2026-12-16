// @ts-check
/**
 * Configuration of the documentation site: a static Starlight site in
 * English and French.
 *
 * The guides are written by hand under `src/content/docs/en/` and translated
 * under `src/content/docs/fr/`, with the same file names. The API reference
 * is generated from the TSDoc comments of the application (`../src`) into
 * `src/content/docs/en/reference/` each time the site is built, started or
 * synchronised: it exists in English only, and the French site shows it with
 * Starlight's "not translated yet" notice. Internal links are checked at
 * build time.
 *
 * The name of the project and its public addresses come from
 * `site.config.mjs`. Nothing is loaded from another origin: fonts are the
 * system ones, search is a static index, and there is no analytics.
 */
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import starlightLinksValidator from 'starlight-links-validator';
import starlightTypeDoc from 'starlight-typedoc';

import { SITE } from './site.config.mjs';

// The build tool reports anonymous usage statistics unless told otherwise.
// Building this site sends nothing: the setting is read each time a command
// is about to report, after this file has been loaded.
process.env.ASTRO_TELEMETRY_DISABLED ??= '1';

/** Root of the application whose code the reference is generated from. */
const APP_ROOT = '..';

/** Folder of the generated reference, under the content of each language. */
const REFERENCE_DIRECTORY = 'reference';

/**
 * Modules of the API reference, by part of the application. Each module is
 * one file of `../src`, named here without `src/` and without its
 * extension; a folder name stands for its `index.ts`.
 *
 * - `protocol`: the five layers of the protocol library;
 * - `shared`: what the page and the relay agree on (frames, limits, headers);
 * - `features`: the public API of each feature of the page.
 */
const REFERENCE_MODULES = {
  protocol: ['primitives', 'x3dh', 'double-ratchet', 'fingerprint', 'attacker'],
  shared: [
    'frames',
    'limits',
    'relay-auth',
    'impersonation',
    'health',
    'security-headers',
    'base64url',
  ],
  features: [
    'conversation',
    'keystore',
    'relay-client',
    'pedagogy',
    'server-view',
    'verification',
    'key-theft',
    'i18n',
    'chat-control',
  ],
};

/** Parts of the application whose modules are single files, not folders. */
const SINGLE_FILE_PARTS = new Set(['shared']);

/**
 * Lists the source files TypeDoc documents, one per module.
 *
 * @returns {string[]} Paths relative to this folder.
 */
function referenceEntryPoints() {
  return Object.entries(REFERENCE_MODULES).flatMap(([part, modules]) =>
    modules.map((module) =>
      SINGLE_FILE_PARTS.has(part)
        ? `${APP_ROOT}/src/${part}/${module}.ts`
        : `${APP_ROOT}/src/${part}/${module}/index.ts`,
    ),
  );
}

/**
 * Builds the sidebar entries of the reference: its first page, then one
 * group per part of the application with one link per module. The members
 * of a module are listed on its own page, not in the sidebar, which every
 * page of the site carries.
 *
 * @returns {import('@astrojs/starlight/types').StarlightUserConfig['sidebar']}
 *   Entries for the "API reference" group.
 */
function referenceSidebar() {
  return [
    { label: 'Overview', translations: { fr: 'Vue d’ensemble' }, slug: REFERENCE_DIRECTORY },
    ...Object.entries(REFERENCE_MODULES).map(([part, modules]) => ({
      label: part,
      items: modules.map((module) => ({
        label: module,
        slug: `${REFERENCE_DIRECTORY}/${part}/${module}`,
      })),
    })),
  ];
}

/**
 * Links of the header that lead out of the site. An address that is not set
 * in `site.config.mjs` adds no link, so the header never shows a dead one.
 *
 * @returns {{ icon: 'github' | 'rocket', label: string, href: string }[]}
 *   The links to show, possibly none.
 */
function externalLinks() {
  /** @type {{ icon: 'github' | 'rocket', label: string, href: string }[]} */
  const links = [];
  if (SITE.demoUrl !== null) {
    links.push({ icon: 'rocket', label: 'Demo', href: SITE.demoUrl });
  }
  if (SITE.repositoryUrl !== null) {
    links.push({ icon: 'github', label: 'Source code', href: SITE.repositoryUrl });
  }
  return links;
}

export default defineConfig({
  // Canonical addresses and the sitemap need the public address of the site.
  ...(SITE.documentationUrl === null ? {} : { site: SITE.documentationUrl }),
  // Every page lives under a language; the bare address leads to English.
  redirects: { '/': '/en/' },
  integrations: [
    starlight({
      title: {
        en: `${SITE.projectName} docs`,
        fr: `Documentation ${SITE.projectName}`,
      },
      defaultLocale: 'en',
      locales: {
        en: { label: 'English', lang: 'en' },
        fr: { label: 'Français', lang: 'fr' },
      },
      // The not-found page is `src/pages/404.astro`, written in both languages.
      disable404Route: true,
      head: [{ tag: 'meta', attrs: { name: 'author', content: SITE.author } }],
      social: externalLinks(),
      customCss: ['./src/styles/theme.css'],
      sidebar: [
        { slug: 'getting-started' },
        {
          label: 'Understanding the protocol',
          translations: { fr: 'Comprendre le protocole' },
          items: [
            { slug: 'protocol/overview' },
            { slug: 'protocol/primitives' },
            { slug: 'protocol/x3dh' },
            { slug: 'protocol/double-ratchet' },
            { slug: 'protocol/relay-visibility' },
            { slug: 'protocol/verification' },
            { slug: 'protocol/key-theft' },
            { slug: 'protocol/intruder' },
          ],
        },
        {
          label: 'How it is built',
          translations: { fr: 'Comment c’est construit' },
          items: [
            { slug: 'architecture' },
            { slug: 'relay' },
            { slug: 'decisions' },
            { slug: 'threat-model' },
          ],
        },
        {
          label: 'Running it',
          translations: { fr: 'Mise en ligne et exploitation' },
          items: [{ slug: 'deployment' }, { slug: 'operations' }],
        },
        {
          label: 'API reference',
          translations: { fr: 'Référence d’API' },
          collapsed: true,
          items: referenceSidebar(),
        },
      ],
      plugins: [
        starlightTypeDoc({
          entryPoints: referenceEntryPoints(),
          tsconfig: `${APP_ROOT}/tsconfig.app.json`,
          output: `en/${REFERENCE_DIRECTORY}`,
          typeDoc: {
            // Title of the first page of the reference.
            name: 'API reference',
            // Each module keeps its own first page, with the header comment
            // of its file; the plugin would drop a page named `README`.
            entryFileName: 'index',
            // A "Defined in" link needs the public address of the
            // repository; without one, the line is left out.
            disableSources: SITE.repositoryUrl === null,
          },
        }),
        starlightLinksValidator({
          // The reference exists in English only: a French page may link to
          // its French address, which Starlight serves from the English text.
          errorOnFallbackPages: false,
        }),
      ],
    }),
  ],
});
