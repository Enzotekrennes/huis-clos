// @ts-check
/**
 * Identity of the documentation site: the one place that holds the name of
 * the documented project and its public addresses.
 *
 * Exposes `SITE`, read by `astro.config.mjs`. No page and no file name
 * repeats the name or an address, so renaming the project or publishing an
 * address is a change to this file only.
 */

/**
 * @typedef {object} SiteIdentity
 * @property {string} projectName - Name of the documented project, shown in
 *   the title of the site.
 * @property {string} author - Author of the project, written in the
 *   metadata of every page.
 * @property {string | null} repositoryUrl - Public address of the source
 *   repository (`https://…`), or `null` while it has none: the link is then
 *   left out of the header, and the reference shows no link to the source.
 * @property {string | null} demoUrl - Public address of the online demo
 *   (`https://…`), or `null` while it has none: the link is then left out
 *   of the header.
 * @property {string | null} documentationUrl - Public address of this site
 *   (`https://…`, without a path), or `null` while it has none: the site is
 *   then built without canonical addresses and without a sitemap.
 */

/** @type {SiteIdentity} */
export const SITE = {
  projectName: 'Huis clos',
  author: 'Enzo Monnier',
  repositoryUrl: 'https://github.com/Enzotekrennes/huis-clos',
  demoUrl: null,
  documentationUrl: null,
};
