/**
 * Reading a remote namespace off the client context.
 *
 * A mounted remote namespace is a Cordis service keyed `remote:<namespace>`.
 * Plain `ctx.get('remote:<ns>')` is the inject-free accessor: it returns
 * `undefined` while the namespace is absent instead of throwing for a missing
 * inject declaration. That matters for `remote:notifierState`, which this
 * plugin contributes itself via `remote.$mount()` after the client fiber starts.
 */
export function remoteService<T>(ctx: { get(name: string): unknown }, name: string): T | undefined {
  try {
    const service = ctx.get(name)
    return service === undefined ? undefined : (service as T)
  } catch {
    return undefined
  }
}
