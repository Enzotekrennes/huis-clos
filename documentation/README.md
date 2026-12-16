# Documentation site

Static documentation site of the project, in English and French, built with Starlight (Astro). It has its own `package.json` and lockfile and is independent of the application's build.

## Requirements

- Node.js `>=22.23.4`.
- The dependencies of the root project installed (`npm ci` at the root): the API reference is generated from the application code and resolves its imports there.

## Commands

Run them from this folder.

| Command                      | Effect                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `npm ci`                     | Installs the dependencies of the site.                                                                   |
| `npm run dev`                | Serves the site locally and regenerates the API reference at start-up.                                   |
| `npm run build`              | Builds the static site into `dist/` and validates every internal link. The build fails on a broken link. |
| `npm run preview`            | Serves the built site.                                                                                   |
| `npm run docs:api`           | Regenerates the API reference only, into `src/content/docs/en/reference/`.                               |
| `npm run check:translations` | Checks that every English guide has a French translation with the same outline.                          |

## Layout

```
site.config.mjs            Name of the project and its public addresses: the only place that holds them
astro.config.mjs           Languages, sidebar, API reference, link validation
glossary.md                English → French terms used by the translations
scripts/                   check-translations.mjs
src/content/docs/en/       Guides, written first
src/content/docs/en/reference/   Generated from the TSDoc comments; never edited, not committed
src/content/docs/fr/       Translations, same file names and same headings
src/styles/theme.css       Accent colours
```

## Rules

- English is the source: edit the English page, then its French translation, using `glossary.md`.
- A statement goes in a page only when the code confirms it.
- The reference is generated: when a reference page is wrong, fix the TSDoc comment in the application.
- The name of the project and the addresses of the repository, the demo and this site live in `site.config.mjs` only. A link whose address is `null` is not rendered.
- Nothing is loaded from another origin: system fonts, a static search index, no analytics.
