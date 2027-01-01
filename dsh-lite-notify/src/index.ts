import { Config } from './host/settings.ts'
import { SummaryEngine, type HostContextLike, type VolatileLike } from './host/summary.ts'
import { provideNotifierState } from './host/typert.ts'

/**
 * Host half of the notifier bundle: the Config schema serves the settings
 * namespace. The client asks for a particular turn only when ready to notify.
 */
export function apply(ctx: HostContextLike, config?: VolatileLike): void {
  const engine = new SummaryEngine(ctx, config)
  const service = {
    getSummary: (sessionId: string, turn: number, maxWaitMs: number) =>
      engine.getSummary(sessionId, turn, maxWaitMs),
    setLocale: (language: string) => {
      const selected = language === 'en' ? 'en' : 'zh'
      engine.setLocale(selected)
      return Promise.resolve(selected)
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
