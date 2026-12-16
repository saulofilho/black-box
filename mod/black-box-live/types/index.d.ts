export type LiveCard = { key: string; head: string; md: string }
export type LiveView = {
  ok: boolean
  status: string
  paused: boolean
  error: string
  cards: LiveCard[]
}

declare module 'claude-code' {
  interface PluginState {
    'black-box-live': { view: Shaped<LiveView> }
  }
}
