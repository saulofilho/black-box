// BLACK BOX live cards in a pane beside the chat. The pane only reads the
// local server (`black-box serve --live` on 127.0.0.1:9043): narration,
// pause state and daily limits all live there, so the page at /live and
// this pane always agree.

import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LiveCard, LiveView } from '../types'

const PANE = 'black-box-live'
const BASE = 'http://127.0.0.1:9043'
const EMPTY: LiveView = { ok: false, status: 'Ligando ao BLACK BOX…', paused: false, error: '', cards: [] }
const view = atom({ plugin: 'black-box-live', key: 'view' } as const, EMPTY, { shape: 'view-1' })

type Card = Record<string, unknown>
type Recent = { type: string; ti: number; bi?: number; moment?: string; kind?: string; phase?: string; label?: string; card: Card }
type Snapshot = {
  paused: boolean
  busy: boolean
  session: { id: string; title: string | null; pending: number } | null
  callsToday: number
  dailyCalls: number
  lastError: string | null
  recent: Recent[]
}

const PHASE: Record<string, string> = {
  explore: 'Explorar', plan: 'Planejar', implement: 'Implementar', verify: 'Verificar', debug: 'Debug', delegate: 'Delegar',
}
const MOMENT: Record<string, string> = { debug: '⚑ Caso de debug', decision: '◆ Decisão', delegate: '⇉ Delegação', navigation: '⌕ Navegação' }
const s = (v: unknown) => (typeof v === 'string' ? v : '')

/** A card as markdown, the way a reply is drawn. */
function toMarkdown(r: Recent): string {
  const c = r.card
  const q = s(c.pergunta) ? `\n\n**Pergunta:** ${s(c.pergunta)}` : ''
  if (r.type === 'block') {
    const why = c.porqueFonte === 'hipotese' ? 'Por quê (hipótese)' : 'Por quê (dito pelo agente)'
    return `${s(c.oQueFez)}\n\n- **Técnica:** ${s(c.tecnica)}\n- **Princípio:** ${s(c.principio)}\n- **${why}:** ${s(c.porque)}${q}`
  }
  if (r.kind === 'debug') return `**Sintoma:** ${s(c.sintoma)}\n\n**Correção:** ${s(c.correcao)}\n\n**Lição:** ${s(c.licao)}${q}`
  if (r.kind === 'decision') return `**ADR · ${s(c.titulo)}**\n\n${s(c.decisao)}\n\n**Consequências:** ${s(c.consequencias)}${q}`
  return `${s(c.resumo) || s(c.estrategia)}${q}`
}

function toView(snap: Snapshot): LiveView {
  const sess = snap.session
  const status = sess
    ? `${snap.paused ? '❚❚ pausado' : snap.busy ? '● narrando' : '● gravando'} · ${sess.title ?? sess.id.slice(0, 8)} · ${sess.pending} na fila · hoje ${snap.callsToday}/${snap.dailyCalls}`
    : `${snap.paused ? '❚❚ pausado' : '● gravando'} · nenhuma sessão ativa`
  const cards: LiveCard[] = snap.recent.slice(0, 6).map((r) => ({
    key: `${r.ti}:${r.type === 'block' ? `b${r.bi}` : r.moment}`,
    head: `T${r.ti + 1} · ${r.type === 'block' ? PHASE[r.phase ?? ''] ?? r.phase : MOMENT[r.kind ?? ''] ?? r.kind}`,
    md: toMarkdown(r),
  }))
  return { ok: true, status, paused: snap.paused, error: snap.lastError ?? '', cards }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'black-box', description: 'Abre os cartões ao vivo do BLACK BOX num painel' })

    const poll = async () => {
      try {
        const res = await $.http.fetch(`${BASE}/api/live`, { timeoutMs: 2500 })
        if (!res.ok) {
          await update($, view, () => ({ ...EMPTY, status: 'BLACK BOX sem modo ao vivo: rode black-box serve --live' }))
          return
        }
        const snap = JSON.parse(res.text) as Snapshot
        await update($, view, () => toView(snap))
      } catch {
        await update($, view, () => ({ ...EMPTY, status: 'BLACK BOX fora do ar: rode black-box serve --live' }))
      }
    }
    void poll()
    $.clock.every(3000, () => { void poll() })

    return next(e)
  })

  on('command.run', { command: 'black-box' }, async ($) => {
    const r = await $.ui.open({ id: PANE, title: 'BLACK BOX' })
    return { text: r.isPlaced ? 'Painel do BLACK BOX aberto.' : 'Esta superfície não mostra painéis; use http://localhost:9043/live.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const v = await read($, view)
    const toggle = async () => {
      await $.http.fetch(`${BASE}/api/live/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-black-box': '1' },
        body: JSON.stringify({ paused: !v.paused }),
        timeoutMs: 2500,
      })
      await update($, view, (old) => ({ ...old, paused: !old.paused, status: old.paused ? '● gravando' : '❚❚ pausado' }))
    }
    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>{v.status}</Text>
        {v.ok && (
          <Button key="pause" onPress={toggle}>{v.paused ? 'Retomar narração' : 'Pausar narração'}</Button>
        )}
        {v.error !== '' && <Text color="warning">Último erro: {v.error}</Text>}
        {v.ok && v.cards.length === 0 && <Text dimColor>Os cartões aparecem aqui segundos depois que cada bloco fecha.</Text>}
        {v.cards.map((c) => (
          <Box key={c.key} flexDirection="column">
            <Text bold>{c.head}</Text>
            <Markdown key={`md-${c.key}`} text={c.md} />
          </Box>
        ))}
      </Box>
    )
  })
}
