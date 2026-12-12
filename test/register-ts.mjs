import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('.ts') && /^\.\/[a-z-]+$/.test(specifier)) {
      const sourceUrl = new URL(specifier + '.ts', context.parentURL);
      if (sourceUrl.protocol === 'file:' && existsSync(sourceUrl)) {
        return nextResolve(sourceUrl.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
