/**
 * Configuration of the validation library (Zod), applied when this module is
 * loaded. Import it for its effect, as the very first import of an entry
 * point (`src/main.tsx`, `worker/index.ts`): it must run before any schema
 * is built, and schemas are built when their modules load.
 *
 * It turns off the compilation of parsers (`jitless`). To know whether it
 * may compile, the library otherwise tries `new Function('')` when the first
 * object schema is built. The Content Security Policy of the page refuses
 * that, the library catches the refusal and validates without compiling, but
 * the browser still reports a violation of `script-src` on every page load.
 * With `jitless` the attempt is not made at all. Validation is unchanged:
 * the page already ran without compiled parsers, and so did the Worker,
 * whose runtime the library recognises and never compiles on.
 *
 * Exposes nothing.
 */
import { z } from 'zod';

z.config({ jitless: true });
