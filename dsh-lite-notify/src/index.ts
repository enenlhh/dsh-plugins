import { Config } from './host/settings.ts'
import { SummaryEngine, type HostContextLike, type VolatileLike } from './host/summary.ts'
import { provideNotifierState } from './host/typert.ts'

/**
 * Host half of the notifier bundle: the Config schema serves the settings
 * namespace, and the summary engine produces AI summaries for the client on
 * `turn/end`. The Client module owns every notification behavior.
 */
export function apply(ctx: HostContextLike, config?: VolatileLike): void {
  const engine = new SummaryEngine(ctx, config)
  const service = {
    getSummary: (sessionId: string, minGeneration: number, maxWaitMs: number) =>
      engine.getSummary(sessionId, minGeneration, maxWaitMs),
    setLocale: (language: string) => {
      engine.setLocale(language === 'en' ? 'en' : 'zh')
      return Promise.resolve({ language: language === 'en' ? 'en' : 'zh' })
    },
  }
  provideNotifierState(ctx, service)
}

/**
 * The plugin's configuration schema. The loader resolves it from this export
 * and serves the `lite-notify` namespace to the settings editor — see
 * `host/settings.ts` for why it is a volatile `any`.
 */
export { Config }
