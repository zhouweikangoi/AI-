import { useRef, useState, type FormEvent } from 'react'
import type { Task } from './types'
import {
  aiConfigured, askMaterials, collectSources, extractiveAnswer, generateSteps,
  heuristicSteps, rankSources, type AiSettings, type SourceRef,
} from './ai'

interface ChatBubble {
  id: string
  role: 'user' | 'assistant'
  content: string
  sources?: SourceRef[]
  engine?: 'ai' | 'local'
  failed?: string
}

interface Props {
  task: Task
  settings: AiSettings
  onUpdateSteps: (steps: string[]) => void
  onOpenSettings: () => void
  onJumpSource: (s: SourceRef) => void
  /** 给还没建索引的 PDF 提取段落文字（打开阅读器时也会自动建） */
  ensureIndexed: () => Promise<void>
  notify: (kind: 'ok' | 'err', text: string) => void
}

/**
 * 下一步（AI）：
 * - 「接下来做什么」：真模型结合断点、批注、转写给出 3 件可执行的事；未配置模型时用本地规则兜底
 * - 「问问材料」：本地先检索 PDF 段落 / 录音转写 / 批注，再让模型带 [编号] 引用作答；
 *   答案里的编号和来源卡片都能点击，直接跳回 PDF 的那一页那一段或录音的那一句
 */
export default function AiPanel({
  task, settings, onUpdateSteps, onOpenSettings, onJumpSource, ensureIndexed, notify,
}: Props) {
  const [stage, setStage] = useState<'idle' | 'indexing' | 'thinking'>('idle')
  const [stepsBusy, setStepsBusy] = useState(false)
  const [askBusy, setAskBusy] = useState(false)
  const [question, setQuestion] = useState('')
  const [messages, setMessages] = useState<ChatBubble[]>([])
  const logRef = useRef<HTMLDivElement>(null)

  const configured = aiConfigured(settings)

  const scrollLog = () => {
    requestAnimationFrame(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }) })
  }

  const generate = async () => {
    if (stepsBusy) return
    setStepsBusy(true)
    setStage('indexing')
    try {
      await ensureIndexed()
      setStage('thinking')
      if (!configured) {
        onUpdateSteps(heuristicSteps(task))
        notify('ok', '没配模型，用了本地规则')
        return
      }
      const sources = await collectSources(task)
      const q = `${task.title} ${task.description} ${task.progress.note} 下一步 继续学习 建议`
      const ranked = rankSources(q, sources, 6)
      try {
        const steps = await generateSteps(settings, task, ranked)
        onUpdateSteps(steps)
        notify('ok', `已生成 ${steps.length} 条`)
      } catch {
        onUpdateSteps(heuristicSteps(task))
        notify('err', '模型调用失败，用本地规则')
      }
    } finally {
      setStepsBusy(false)
      setStage('idle')
    }
  }

  const ask = async (e: FormEvent) => {
    e.preventDefault()
    const q = question.trim()
    if (!q || askBusy) return
    setQuestion('')
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: 'user', content: q }])
    scrollLog()
    setAskBusy(true)
    setStage('indexing')
    try {
      await ensureIndexed()
      setStage('thinking')
      const all = await collectSources(task)
      const ranked = rankSources(q, all, 5)
      if (!configured) {
        setMessages((prev) => [...prev, {
          id: crypto.randomUUID(), role: 'assistant', engine: 'local',
          content: extractiveAnswer(ranked), sources: ranked.slice(0, 3),
        }])
        scrollLog()
        return
      }
      try {
        const answer = await askMaterials(settings, task, ranked.length ? ranked : all.slice(0, 5), q)
        // 引用编号 [n] 对应传入模型的第 n 条材料（即 ranked[n-1]）
        const srcs = ranked.length ? ranked : all.slice(0, 5)
        setMessages((prev) => [...prev, {
          id: crypto.randomUUID(), role: 'assistant', engine: 'ai', content: answer, sources: srcs,
        }])
      } catch (err) {
        const msg = err instanceof Error ? err.message : '未知错误'
        setMessages((prev) => [...prev, {
          id: crypto.randomUUID(), role: 'assistant', engine: 'local', failed: msg,
          content: extractiveAnswer(ranked), sources: ranked.slice(0, 3),
        }])
      }
      scrollLog()
    } finally {
      setAskBusy(false)
      setStage('idle')
    }
  }

  const busyLabel = stage === 'indexing' ? '提取材料…' : stage === 'thinking' ? '思考中…' : ''

  return (
    <section className="block ai-block">
      <div className="ai-head">
        <div className="ai-head-left">
          <label className="block-label">下一步</label>
          <span className={configured ? 'ai-chip on' : 'ai-chip'}>
            {configured ? `真模型 · ${settings.model}` : '未配置模型 · 本地检索'}
          </span>
        </div>
        <button className="btn small" onClick={onOpenSettings}>模型设置</button>
      </div>

      <div className="ai-grid">
        <div className="ai-card">
          <div className="ai-card-head">
            <span className="ai-card-title">接下来做什么</span>
            <button className="btn small" onClick={() => void generate()} disabled={stepsBusy}>
              {stepsBusy ? busyLabel : (task.nextSteps.length ? '重新生成' : 'AI 生成下一步')}
            </button>
          </div>
          {task.nextSteps.length ? (
            <ol className="ai-steps">
              {task.nextSteps.map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          ) : (
            <p className="ai-empty">还没有建议</p>
          )}
        </div>

        <div className="ai-card ask-card">
          <div className="ai-card-head">
            <span className="ai-card-title">问材料</span>
            {messages.length > 0 && (
              <button className="link-btn" onClick={() => setMessages([])}>清空</button>
            )}
          </div>
          <div className="ask-log" ref={logRef}>
            {messages.length === 0 && (
              <p className="ai-empty">问材料里的问题，答案会给来源</p>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'ask-msg user' : 'ask-msg assistant'}>
                {m.role === 'user' ? (
                  <div className="ask-bubble user">{m.content}</div>
                ) : (
                  <div className="ask-bubble assistant">
                    {m.failed && <div className="ask-failed">模型调用失败：{m.failed}。下面是本地检索结果</div>}
                    <div className="ask-answer">{renderWithCitations(m.content, m.sources ?? [], onJumpSource)}</div>
                    {m.sources && m.sources.length > 0 && (
                      <div className="ask-sources">
                        <span className="ask-sources-label">来源</span>
                        <div className="ask-source-list">
                          {m.sources.map((s, i) => (
                            <button key={s.key} className="source-chip" onClick={() => onJumpSource(s)}>
                              <b>{i + 1}</b>
                              <span>{s.label}{s.kind === 'audio' ? ' · 录音' : ''}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="ask-meta">
                      {m.engine === 'ai' ? '模型生成，点来源核对原文' : '本地检索结果'}
                    </div>
                  </div>
                )}
              </div>
            ))}
            {askBusy && <div className="ask-thinking">{busyLabel || '思考中…'}</div>}
          </div>
          <form className="ask-form" onSubmit={(e) => void ask(e)}>
            <input
              className="ask-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="问材料里的问题"
              aria-label="向材料提问"
            />
            <button className="btn" type="submit" disabled={askBusy || !question.trim()}>
              {askBusy ? busyLabel : '提问'}
            </button>
          </form>
        </div>
      </div>
    </section>
  )
}

function renderBold(text: string, keyBase: string) {
  const segs = text.split(/(\*\*[^*]+\*\*)/g)
  return segs.map((seg, i) => {
    const m = /^\*\*([^*]+)\*\*$/.exec(seg)
    return m ? <strong key={`${keyBase}-b${i}`}>{m[1]}</strong> : <span key={`${keyBase}-t${i}`}>{seg}</span>
  })
}

function renderWithCitations(content: string, sources: SourceRef[], onJump: (s: SourceRef) => void) {
  const parts = content.split(/(\[\d+\])/g)
  return parts.map((part, i) => {
    const m = /^\[(\d+)\]$/.exec(part)
    if (m) {
      const s = sources[Number(m[1]) - 1]
      if (s) {
        return (
          <button key={`c${i}`} className="cite-ref" onClick={() => onJump(s)} title={`跳到来源：${s.label}`}>
            [{m[1]}]
          </button>
        )
      }
    }
    return <span key={`p${i}`}>{renderBold(part, `p${i}`)}</span>
  })
}
