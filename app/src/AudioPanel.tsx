import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Material, TranscriptSegment } from './types'
import { formatSeconds } from './types'
import { asrConfigured, makeSegment, transcribeAudio, type AiSettings } from './ai'

interface Props {
  blob: Blob
  material: Material
  startAt?: number
  aiSettings: AiSettings
  onTranscriptChange: (segments: TranscriptSegment[]) => void
  onDurationChange?: (duration: number) => void
  /** 播放/跳转/暂停时上报进度，用于断点锚点（听到第几秒）同步到其他设备 */
  onAnchorChange?: (timestamp: number) => void
  onMinimize?: (timestamp: number) => void
  onClose: () => void
  notify: (kind: 'ok' | 'err', text: string) => void
  onOpenSettings?: () => void
}

const RATES = [1, 1.25, 1.5, 2]

/**
 * 录音播放与转写面板（点回原话）：
 * - 点任意一句转写 → 立刻跳到那句话的录音位置播放
 * - 播放时当前句自动高亮
 * - 转写可手动增删改，也可一键用 AI 模型整段转写
 * - 可缩成悬浮小窗，边听边回任务页写笔记
 */
export default function AudioPanel({
  blob, material, startAt, aiSettings, onTranscriptChange, onDurationChange,
  onAnchorChange, onMinimize, onClose, notify, onOpenSettings,
}: Props) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const segRefs = useRef(new Map<string, HTMLLIElement>())
  const [url, setUrl] = useState('')
  const [playing, setPlaying] = useState(false)
  const [cur, setCur] = useState(startAt ?? 0)
  const [duration, setDuration] = useState(material.duration ?? 0)
  const [rate, setRate] = useState(1)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [focusSegId, setFocusSegId] = useState<string | null>(null)
  const [transcribing, setTranscribing] = useState(false)

  const segs = useMemo(
    () => [...(material.transcript ?? [])].sort((a, b) => a.start - b.start),
    [material.transcript],
  )

  useEffect(() => {
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])

  const findActive = useCallback((t: number, list: TranscriptSegment[]) => {
    let found: TranscriptSegment | null = null
    for (const s of list) {
      if (s.start - 0.08 <= t) found = s
      else break
    }
    return found?.id ?? null
  }, [])

  // 初始定位到断点时间
  useEffect(() => {
    const audio = audioRef.current
    if (!audio || startAt == null || startAt <= 0) return
    const onMeta = () => {
      const d = Number.isFinite(audio.duration) ? audio.duration : (material.duration ?? 0)
      audio.currentTime = Math.min(startAt, Math.max(0, d - 0.1))
      setCur(audio.currentTime)
    }
    if (audio.readyState >= 1) onMeta()
    else audio.addEventListener('loadedmetadata', onMeta, { once: true })
    return () => audio.removeEventListener('loadedmetadata', onMeta)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // 当前句高亮跟随播放进度
  useEffect(() => {
    if (segs.length) setActiveId(findActive(cur, segs))
  }, [cur, segs, findActive])

  // 自动滚动到当前句
  useEffect(() => {
    if (!playing || !activeId) return
    const el = segRefs.current.get(activeId)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [activeId, playing])

  const togglePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => notify('err', '无法播放这段录音'))
    else audio.pause()
  }, [notify])

  const jumpTo = (t: number, autoplay = true) => {
    const audio = audioRef.current
    if (!audio) return
    const safe = Math.max(0, Math.min(t, duration || t))
    audio.currentTime = safe
    setCur(safe)
    onAnchorChange?.(Math.floor(safe))
    if (autoplay) void audio.play().catch(() => { /* 播放失败保持就绪 */ })
  }

  const skip = (delta: number) => {
    const audio = audioRef.current
    if (!audio) return
    jumpTo(Math.max(0, Math.min(duration || 0, audio.currentTime + delta)), playing)
  }

  const changeRate = (r: number) => {
    setRate(r)
    if (audioRef.current) audioRef.current.playbackRate = r
  }

  const commitSegments = (next: TranscriptSegment[]) => {
    onTranscriptChange([...next].sort((a, b) => a.start - b.start))
  }

  const updateSegText = (id: string, text: string) => {
    commitSegments(segs.map((s) => (s.id === id ? { ...s, text } : s)))
  }

  const deleteSeg = (id: string) => {
    commitSegments(segs.filter((s) => s.id !== id))
  }

  const addSegmentAtCurrent = () => {
    const start = Math.floor(cur)
    const nextSeg = segs.find((s) => s.start > start)
    const end = Math.min(duration || start + 6, nextSeg ? Math.max(nextSeg.start, start + 1) : start + 6)
    const seg = makeSegment(start, end, '')
    commitSegments([...segs, seg])
    setFocusSegId(seg.id)
    const audio = audioRef.current
    if (audio && !audio.paused) audio.pause()
  }

  const runAiTranscribe = async () => {
    if (!asrConfigured(aiSettings)) {
      notify('err', '请先在「模型设置」里填写 API Key 和语音转写模型')
      onOpenSettings?.()
      return
    }
    setTranscribing(true)
    try {
      const res = await transcribeAudio(aiSettings, blob, duration)
      commitSegments(res.segments)
      notify('ok', `AI 转写完成，共 ${res.segments.length} 句，点击任意一句可回听原话`)
    } catch (e) {
      notify('err', e instanceof Error ? e.message : 'AI 转写失败')
    } finally {
      setTranscribing(false)
    }
  }

  const handleClose = () => {
    const audio = audioRef.current
    const t = audio?.currentTime ?? cur
    audio?.pause()
    onAnchorChange?.(Math.floor(t))
    onClose()
  }

  const handleMinimize = () => {
    if (!onMinimize) return
    const audio = audioRef.current
    const t = audio?.currentTime ?? cur
    audio?.pause()
    onAnchorChange?.(Math.floor(t))
    onMinimize(t)
  }

  // 空格播放/暂停，Esc 关闭；输入批注文字时不拦截
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.code === 'Space') { e.preventDefault(); togglePlay() }
      else if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [togglePlay, cur])

  const activeSeg = segs.find((s) => s.id === activeId) ?? null
  const pct = duration > 0 ? Math.min(100, (cur / duration) * 100) : 0

  return (
    <div className="audio-overlay" role="dialog" aria-label="录音播放与转写">
      <div className="audio-panel">
        <header className="audio-head">
          <div className="audio-title-wrap">
            <span className="audio-title">{material.name}</span>
            <span className="audio-sub">
              {duration > 0 ? formatSeconds(duration) : '--:--'} · 转写 {segs.length} 句
            </span>
          </div>
          <div className="audio-actions">
            {onMinimize && <button className="btn small" onClick={handleMinimize}>悬浮小窗</button>}
            <button className="btn small danger" onClick={handleClose}>关闭</button>
          </div>
        </header>

        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const a = e.currentTarget
            const d = Number.isFinite(a.duration) ? a.duration : (material.duration ?? 0)
            setDuration(d)
            if (!material.duration || Math.abs((material.duration ?? 0) - d) > 1) onDurationChange?.(d)
            a.playbackRate = rate
          }}
          onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={(e) => {
            setPlaying(false)
            onAnchorChange?.(Math.floor(e.currentTarget.currentTime))
          }}
          onEnded={() => setPlaying(false)}
        />

        <div className="audio-layout">
          <section className="audio-player-card">
            <div className="audio-now">
              {activeSeg ? (
                <>
                  <span className="audio-now-time">{formatSeconds(activeSeg.start)}</span>
                  <span className="audio-now-text">{activeSeg.text || '（这一句还没有文字）'}</span>
                </>
              ) : (
                <span className="audio-now-empty">点右侧任意一句转写，就会跳回那句话的原声</span>
              )}
            </div>

            <div className="audio-track">
              <div className="audio-track-fill" style={{ width: `${pct}%` }} />
              {duration > 0 && segs.map((s) => (
                <span key={s.id} className="audio-mark" style={{ left: `${Math.min(100, (s.start / duration) * 100)}%` }} />
              ))}
              <input
                className="audio-range"
                type="range" min={0} max={Math.max(duration, 1)} step={0.1} value={Math.min(cur, Math.max(duration, 1))}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  const audio = audioRef.current
                  if (audio) audio.currentTime = v
                  setCur(v)
                }}
                onMouseUp={() => onAnchorChange?.(Math.floor(audioRef.current?.currentTime ?? cur))}
                onTouchEnd={() => onAnchorChange?.(Math.floor(audioRef.current?.currentTime ?? cur))}
                aria-label="播放进度"
              />
            </div>

            <div className="audio-time-row">
              <span>{formatSeconds(cur)}</span>
              <span>{formatSeconds(duration)}</span>
            </div>

            <div className="audio-controls">
              <button className="btn small" onClick={() => skip(-5)}>« 5 秒</button>
              <button className="btn primary audio-play" onClick={togglePlay}>
                {playing ? '⏸ 暂停' : '▶ 播放'}
              </button>
              <button className="btn small" onClick={() => skip(5)}>5 秒 »</button>
            </div>

            <div className="audio-rate-row">
              <span className="audio-rate-label">倍速</span>
              {RATES.map((r) => (
                <button
                  key={r}
                  className={rate === r ? 'rate-btn active' : 'rate-btn'}
                  onClick={() => changeRate(r)}
                >{r}x</button>
              ))}
            </div>

            <p className="audio-tip">点击转写句即回听原话；播放器进度会作为断点随任务同步，换设备接着听。</p>
          </section>

          <section className="transcript-pane">
            <div className="transcript-head">
              <span className="transcript-title">转写文字</span>
              <div className="transcript-tools">
                <button className="btn small" onClick={addSegmentAtCurrent}>＋ 当前时间加一句</button>
                <button className="btn small primary" onClick={() => void runAiTranscribe()} disabled={transcribing}>
                  {transcribing ? 'AI 转写中…' : 'AI 转写'}
                </button>
              </div>
            </div>

            {segs.length === 0 ? (
              <div className="transcript-empty">
                <p>这段录音还没有转写。</p>
                <ul>
                  <li>点「AI 转写」：用你在模型设置里配置的语音模型自动生成带时间点的转写；</li>
                  <li>或边听边点「＋ 当前时间加一句」，手动记下重点原话；</li>
                  <li>课堂录音时浏览器支持实时转写的话，转写已经在这里了。</li>
                </ul>
              </div>
            ) : (
              <ul className="seg-list">
                {segs.map((s) => (
                  <SegItem
                    key={s.id}
                    seg={s}
                    active={s.id === activeId}
                    autoFocus={s.id === focusSegId}
                    onJump={() => jumpTo(s.start)}
                    onTextCommit={(text) => updateSegText(s.id, text)}
                    onDelete={() => deleteSeg(s.id)}
                    onEditing={() => { if (audioRef.current && !audioRef.current.paused) audioRef.current.pause() }}
                    registerRef={(el) => {
                      if (el) segRefs.current.set(s.id, el)
                      else segRefs.current.delete(s.id)
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

function SegItem({
  seg, active, autoFocus, onJump, onTextCommit, onDelete, onEditing, registerRef,
}: {
  seg: TranscriptSegment
  active: boolean
  autoFocus: boolean
  onJump: () => void
  onTextCommit: (text: string) => void
  onDelete: () => void
  onEditing: () => void
  registerRef: (el: HTMLLIElement | null) => void
}) {
  const [text, setText] = useState(seg.text)
  const ref = useRef<HTMLTextAreaElement>(null)
  const lastId = useRef(seg.id)
  const editedRef = useRef(false)

  useEffect(() => {
    if (lastId.current !== seg.id) {
      lastId.current = seg.id
      setText(seg.text)
    }
  }, [seg.id, seg.text])

  useEffect(() => {
    if (!editedRef.current) setText(seg.text)
  }, [seg.text])

  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus()
      ref.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [autoFocus])

  const commit = () => {
    editedRef.current = false
    const v = ref.current?.value ?? text
    if (v !== seg.text) onTextCommit(v)
  }

  return (
    <li ref={registerRef} className={active ? 'seg-item active' : 'seg-item'}>
      <button className="seg-time" onClick={onJump} title="点击从这句开始播放">
        ▶ {formatSeconds(seg.start)}
      </button>
      <textarea
        ref={ref}
        className="seg-text"
        rows={Math.max(1, Math.min(4, Math.ceil((text.length + 6) / 26)))}
        value={text}
        placeholder="（这一句还没有文字，点击这里补记原话）"
        onFocus={() => { editedRef.current = true; onEditing() }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
      />
      <button className="seg-del" onClick={onDelete} title="删除这一句" aria-label="删除这一句">×</button>
    </li>
  )
}
